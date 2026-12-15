// Travel workspace (frontend/travel-view.js): travel clients get their own nav, a "Today" home and
// a Departures calendar; Trips/Quotes/… drive the embedded travel-agency.html. Same hermetic
// file:// setup as hospitality-pro.spec.js — every off-origin request is blocked.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dashboardUrl = 'file://' + path.resolve(__dirname, '../dashboard.html');

function iso(offsetDays) {
  const d = new Date(); d.setDate(d.getDate() + offsetDays);
  return d.toISOString().slice(0, 10);
}
// A few days ahead but never past this month's end — the Departures calendar lists only the
// current month, so a "+3 days" trip on the 29th fell into next month and the test failed.
function isoThisMonth(offsetDays) {
  const d = new Date(), last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  d.setDate(Math.min(d.getDate() + offsetDays, last));
  return d.toISOString().slice(0, 10);
}

async function openTravel(page, client) {
  await page.route('**/*', (route) => (route.request().url().startsWith('file://') ? route.continue() : route.abort()));
  await page.goto(dashboardUrl, { waitUntil: 'domcontentloaded' });
  await page.evaluate(({ rec, today, soon, later, tripStart }) => {
    document.getElementById('app').classList.add('show');
    document.getElementById('gate')?.style.setProperty('display', 'none');
    try { localStorage.removeItem('lv_travel_view_7'); } catch (e) {}
    // @ts-ignore
    clientId = 7; clientRecord = rec; sessionToken = 't'; myEmail = '';
    // @ts-ignore
    allLeads = [
      { Id: 1, Name: 'Asha', Phone: '9190000001', Date: today, Stage: 'new', Destination: 'Dubai', TravelDates: `${tripStart} → ${later}`, ServiceCategory: 'Package' },
      { Id: 2, Name: 'Ravi', Phone: '9190000002', Date: today, Stage: 'human_handover', Handover: 'Yes', Destination: 'Dubai' },
    ];
    // @ts-ignore
    _taBookings = [
      { Id: 5, client_name: 'Meera', package_name: 'Bali 5N', departure_date: today, pax: 2, currency: 'AED', cost_price: 3000, sell_price: 4000, deposit: 1000, status: 'confirmed', CreatedAt: today },
      { Id: 6, client_name: 'John', package_name: 'Baku 4N', departure_date: soon, pax: 1, currency: 'AED', cost_price: 1000, sell_price: 1500, deposit: 0, status: 'quoted', CreatedAt: today },
    ];
    // @ts-ignore
    applyTheme(rec.industry);
    // @ts-ignore
    navigate('travelhome');
  }, { rec: client, today: iso(0), soon: iso(3), later: iso(8), tripStart: isoThisMonth(3) });
}

test.describe('travel workspace', () => {
  test.use({ viewport: { width: 1400, height: 900 } });

  test('wide screens get one top bar: logo, travel tabs, search and account in the header', async ({ page }) => {
    await openTravel(page, { industry: 'travel', ta_enabled: 'Yes', client_name: 'Acme Travels' });
    await expect(page.locator('html')).toHaveClass(/tv-onebar/);
    await expect(page.locator('#hdr > #travelNav')).toBeVisible();
    await expect(page.locator('#desktopNav')).toBeHidden();
    const hdr = await page.locator('#hdr').boundingBox();
    expect(hdr.height).toBeLessThanOrEqual(57);
    // The page starts right under the one bar (no second row of tabs).
    const nav = await page.locator('#travelNav').boundingBox();
    expect(nav.y).toBeGreaterThanOrEqual(hdr.y);
    expect(nav.y + nav.height).toBeLessThanOrEqual(hdr.y + hdr.height + 1);
    await expect(page.locator('#hUpdated')).toBeHidden();
    await expect(page.locator('#hdr #profileBtn')).toBeVisible();
    // Tabs still work from the header, dropdowns included.
    await page.locator('#travelNav .dnGroup:has([data-page="departures"]) .dnGroupBtn').hover();
    await expect(page.locator('#travelNav .dnTab[data-page="departures"]')).toBeVisible();
    if (process.env.SHOT3) await page.screenshot({ path: process.env.SHOT3 });
    // Narrower: the tabs go back to their own row.
    await page.setViewportSize({ width: 1100, height: 900 });
    await expect(page.locator('html')).not.toHaveClass(/tv-onebar/);
    await expect(page.locator('#hdr > #travelNav')).toHaveCount(0);
    await expect(page.locator('#travelNav')).toBeVisible();
    await page.setViewportSize({ width: 1400, height: 900 });
    await expect(page.locator('#hdr > #travelNav')).toHaveCount(1);
  });

  test('travel client gets the travel nav and Today home', async ({ page }) => {
    await openTravel(page, { industry: 'travel', ta_enabled: 'Yes', client_name: 'Acme Travels' });
    await expect(page.locator('#travelNav')).toBeVisible();
    await expect(page.locator('#desktopNav')).toBeHidden();
    await expect(page.locator('#travelNav .dnTab[data-page="travelhome"]')).toHaveClass(/active/);
    await expect(page.locator('#travelNav')).toContainText('Inquiries');
    await expect(page.locator('#travelNav')).toContainText('Departures');

    const home = page.locator('#tvHomeBody');
    await expect(home).toContainText('Acme Travels');
    await expect(home.locator('.tv-kpi', { hasText: 'Departures today' }).locator('.stat-val')).toHaveText('1');
    await expect(home.locator('.tv-kpi', { hasText: 'Waiting for agent' }).locator('.stat-val')).toHaveText('1');
    await expect(home.locator('.tv-kpi', { hasText: 'Open quotes' })).toContainText('AED 1,500');
    // Balance due: 4000-1000 for Meera, 1500 for John
    await expect(home.locator('.tv-kpi', { hasText: 'Balance due' })).toContainText('AED 4,500');
    await expect(home.locator('.tv-kpi', { hasText: 'Sales this month' })).toContainText('margin AED 1,500');
    await expect(home).toContainText('Dubai');
  });

  test('Today → Inquiry analytics: period, filters, conversion and drill-down', async ({ page }) => {
    await openTravel(page, { industry: 'travel', ta_enabled: 'Yes' });
    // @ts-ignore
    await page.evaluate(({ y }) => {
      localStorage.removeItem('lv_tva_filters');
      _tva = { period: 'week', from: '', to: '', source: '', cat: '', agent: '', outcome: '' };
      allLeads.push({ Id: 9, Name: 'Won one', Date: y, Stage: 'won', ServiceCategory: 'Visa' });
      _taBookings.push({ Id: 7, lead_id: 1, status: 'quoted', sell_price: 900 });
      tvaSet('period', '7');
    }, { y: iso(-1) });
    const card = page.locator('#tvAnalytics');
    const tile = (l) => card.locator('.tva-tile', { has: page.locator('.tva-tlbl', { hasText: new RegExp('^' + l + '$') }) }).locator('.tva-tval');
    await expect(tile('Inquiries')).toHaveText('3');
    await expect(tile('Quoted')).toHaveText('2'); // Asha has a Trip, the won lead counts as quoted
    await expect(tile('Conversion')).toHaveText('33%');
    await card.locator('select[aria-label="Category"]').selectOption('Visa');
    await expect(tile('Inquiries')).toHaveText('1');
    await card.locator('.tva-clear').click();
    await card.locator('.tva-seg button', { hasText: 'Today' }).click();
    await expect(tile('Inquiries')).toHaveText('2');
    await expect(card).toContainText('Suggestions');
  });

  test('departures calendar shows a booking\'s return day', async ({ page }) => {
    await openTravel(page, { industry: 'travel', ta_enabled: 'Yes' });
    // @ts-ignore
    await page.evaluate((ret) => { _taBookings[1].return_date = ret; }, iso(6));
    await page.locator('#travelNav .dnGroup:has([data-page="departures"]) .dnGroupBtn').hover(); // inside the Sales / Operations dropdown
    await page.locator('#travelNav .dnTab[data-page="departures"]').click();
    // @ts-ignore
    await page.evaluate((m) => { _tvCalMonth = m; renderDepartures(); }, iso(6).slice(0, 7));
    await expect(page.locator('#tvDepBody .tv-cal .tv-ev.return', { hasText: 'John' })).toContainText('Baku 4N');
  });

  test('departures calendar shows trips and inquiry travel dates', async ({ page }) => {
    await openTravel(page, { industry: 'travel', ta_enabled: 'Yes' });
    await page.locator('#travelNav .dnGroup:has([data-page="departures"]) .dnGroupBtn').hover(); // inside the Sales / Operations dropdown
    await page.locator('#travelNav .dnTab[data-page="departures"]').click();
    const dep = page.locator('#tvDepBody');
    await expect(dep.locator('.tv-ev.booking', { hasText: 'Meera' }).first()).toBeVisible();
    // Asha travels in 3 days — next month near a month's end, so open the month her trip is in.
    // @ts-ignore
    await page.evaluate((m) => { _tvCalMonth = m; renderDepartures(); }, iso(3).slice(0, 7));
    await expect(dep.locator('.tv-row', { hasText: 'Asha' }).first()).toBeVisible();
    await dep.locator('input[type="checkbox"]').uncheck();
    await expect(dep.locator('.tv-row', { hasText: 'Asha' })).toHaveCount(0);
  });

  test('departures calendar shows each inquiry\'s travel-profile trips — from chat, with returns, route filter and Completed', async ({ page }) => {
    await openTravel(page, { industry: 'travel', ta_enabled: 'Yes' });
    // @ts-ignore
    await page.evaluate(({ dep, ret, past1, past2 }) => {
      allLeads.push(
        { Id: 3, Name: 'Fathima', Phone: '9190000003', Date: dep, Stage: 'new', TravelRoute: 'Calicut → Dubai', TravelRouteBy: 'auto',
          TravelTrips: JSON.stringify([{ id: 'a', route: 'Calicut → Dubai', depart: dep, ret, auto: true }]) },
        { Id: 4, Name: 'Noor', Phone: '9190000004', Date: dep, Stage: 'new', TravelRoute: 'Kochi → Sharjah',
          TravelTrips: JSON.stringify([{ id: 'b', route: 'Kochi → Sharjah', depart: dep, ret: '' }, { id: 'c', route: 'Kochi → Sharjah', depart: past1, ret: past2 }]) });
      navigate('travelhome');
    }, { dep: iso(4), ret: iso(9), past1: iso(-9), past2: iso(-6) });
    // Today → "travelling in the next 14 days" shows the route and where the date came from.
    const soon = page.locator('#tvHomeBody .card', { hasText: 'travelling in the next 14 days' });
    await expect(soon.locator('.tv-row', { hasText: 'Fathima' })).toContainText('Calicut → Dubai');
    await expect(soon.locator('.tv-row', { hasText: 'Fathima' })).toContainText('from chat');

    await page.locator('#travelNav .dnGroup:has([data-page="departures"]) .dnGroupBtn').hover(); // inside the Sales / Operations dropdown
    await page.locator('#travelNav .dnTab[data-page="departures"]').click();
    const dep = page.locator('#tvDepBody');
    // @ts-ignore — look at the month of Fathima's travel date (the test may run at a month end).
    await page.evaluate((m) => { _tvCalMonth = m; renderDepartures(); }, iso(4).slice(0, 7));
    const ev = dep.locator('.tv-cal .tv-ev', { hasText: 'Fathima' }).first();
    await expect(ev).toContainText('Fathima · Calicut → Dubai');
    await expect(ev).toHaveClass(/inquiry/);
    await expect(ev).toHaveClass(/auto/);
    await expect(dep.locator('.tv-row', { hasText: 'Fathima' }).first()).toContainText('from chat');
    // The return shows too (route reversed) — check in its own month.
    // @ts-ignore
    await page.evaluate((m) => { _tvCalMonth = m; renderDepartures(); }, iso(9).slice(0, 7));
    await expect(dep.locator('.tv-cal .tv-ev.return', { hasText: 'Fathima' })).toContainText('Dubai → Calicut');
    // Route filter: only that route's inquiries.
    // @ts-ignore
    await page.evaluate((m) => { _tvCalMonth = m; renderDepartures(); }, iso(4).slice(0, 7));
    await dep.locator('select[aria-label="Inquiry route"]').selectOption('Kochi → Sharjah');
    await expect(dep.locator('.tv-cal .tv-ev.inquiry', { hasText: 'Fathima' })).toHaveCount(0);
    await expect(dep.locator('.tv-cal .tv-ev.inquiry', { hasText: 'Noor' }).first()).toBeVisible();
    // A finished trip is shown as Completed.
    // @ts-ignore
    await page.evaluate((m) => { tvSetCalRoute(''); _tvCalMonth = m; renderDepartures(); }, iso(-9).slice(0, 7));
    await expect(dep.locator('.tv-cal .tv-ev.inquiry.done', { hasText: 'Noor' })).toBeVisible();
    await expect(dep.locator('.tv-row', { hasText: 'Noor' }).first()).toContainText('Completed');
    // Tapping an inquiry opens its travel profile.
    await dep.locator('.tv-cal .tv-ev.inquiry.done', { hasText: 'Noor' }).click();
    await expect(page.locator('#detailTravelCrm .tc-card')).toContainText('Kochi → Sharjah');
  });

  test('Trips opens the agency frame on bookings in travel-shell mode', async ({ page }) => {
    await openTravel(page, { industry: 'travel', ta_enabled: 'Yes' });
    await page.locator('#travelNav .dnGroup:has([data-page="tvtrips"]) .dnGroupBtn').hover(); // inside the Sales / Operations dropdown
    await page.locator('#travelNav .dnTab[data-page="tvtrips"]').click();
    await expect(page.locator('#pageAgency')).toBeVisible();
    const src = await page.locator('#agencyFrame').getAttribute('src');
    expect(src).toContain('tab=bookings');
    expect(src).toContain('shell=travel');
  });

  test('agency pages are hidden when the Travel Agency module is off', async ({ page }) => {
    await openTravel(page, { industry: 'travel', ta_enabled: 'No' });
    await expect(page.locator('#travelNav .dnTab[data-page="tvtrips"]')).toHaveCount(0);
    await expect(page.locator('#travelNav .dnTab[data-page="leads"]')).toHaveCount(1);
    await expect(page.locator('#tvHomeBody .tv-banner')).toContainText('Travel Agency');
  });

  test('switching to classic view restores the regular nav and back', async ({ page }) => {
    await openTravel(page, { industry: 'travel', ta_enabled: 'Yes' });
    await page.evaluate(() => { /* @ts-ignore */ tvGo('__classic'); });
    await expect(page.locator('#desktopNav')).toBeVisible();
    await expect(page.locator('#travelNav')).toBeHidden();
    await expect(page.locator('#pageHome')).toBeVisible();
    await page.locator('#dnTvSwitch').click();
    await expect(page.locator('#travelNav')).toBeVisible();
    await expect(page.locator('#pageTravelhome')).toBeVisible();
  });

  test('non-travel clients are unaffected', async ({ page }) => {
    await openTravel(page, { industry: 'healthcare', ta_enabled: 'No' });
    await expect(page.locator('#travelNav')).toBeHidden();
    await expect(page.locator('#desktopNav')).toBeVisible();
    await expect(page.locator('#dnTvSwitch')).toBeHidden();
  });
});

test.describe('travel workspace — fast loading', () => {
  test.use({ viewport: { width: 1400, height: 900 } });

  test('Today paints trips from the session cache before taLoad returns', async ({ page }) => {
    await page.route('**/*', (route) => (route.request().url().startsWith('file://') ? route.continue() : route.abort()));
    await page.goto(dashboardUrl, { waitUntil: 'domcontentloaded' });
    await page.evaluate((today) => {
      document.getElementById('app').classList.add('show');
      document.getElementById('gate')?.style.setProperty('display', 'none');
      sessionStorage.setItem('lv_tv_ta_7', JSON.stringify({ ts: Date.now(), bookings: [
        { client_name: 'Cached Meera', package_name: 'Bali 5N', departure_date: today, pax: 2, currency: 'AED', sell_price: 4000, deposit: 4000, status: 'confirmed' },
      ], umrah: [], cars: [] }));
      // @ts-ignore
      clientId = 7; clientRecord = { industry: 'travel', ta_enabled: 'Yes' }; sessionToken = 't'; myEmail = ''; allLeads = [];
      // @ts-ignore
      applyTheme('travel'); navigate('travelhome');
    }, iso(0));
    await expect(page.locator('#tvHomeBody')).toContainText('Cached Meera');
  });

  test('the Trips frame preloads in the background', async ({ page }) => {
    await openTravel(page, { industry: 'travel', ta_enabled: 'Yes' });
    await expect(page.locator('#pageAgency')).toBeHidden();
    await expect(page.locator('#agencyFrame')).toHaveAttribute('src', /shell=travel.*tab=bookings/, { timeout: 10000 });
  });
});

test('travel-agency.html loads slim leads in parallel and falls back to full rows', async ({ page }) => {
  const WORKER = 'https://leadvyne-api-proxy.leadvyne.workers.dev';
  const ids = { packages: 'tp', bookings: 'tb', cases: 'tc', itineraries: 'ti', umrah_groups: 'tu' };
  const leadUrls = [];
  await page.route('**/*', async (route) => {
    const url = route.request().url();
    if (url.startsWith('file://')) return route.continue();
    if (!url.startsWith(WORKER)) return route.abort();
    const u = new URL(url);
    if (u.pathname.endsWith('/records/7')) return route.fulfill({ json: { Id: 7, ta_enabled: 'Yes', ta_table_ids: JSON.stringify(ids) } });
    if (u.pathname.includes('/tables/mvg6rcw0ia5qqrx/records')) {
      leadUrls.push(url);
      if (u.searchParams.get('fields')) return route.fulfill({ status: 422, json: { msg: 'Field not found' } });
      return route.fulfill({ json: { list: [{ Id: 1, Name: 'Asha', Phone: '1', ServiceCategory: 'Package' }] } });
    }
    if (u.pathname.includes('/tables/tb/records')) return route.fulfill({ json: { list: [{ Id: 9, client_name: 'Meera', package_name: 'Bali 5N', status: 'confirmed', sell_price: 10, deposit: 10 }] } });
    if (u.pathname.includes('/tables/')) return route.fulfill({ json: { list: [] } });
    return route.fulfill({ json: { list: [] } });
  });
  const url = 'file://' + path.resolve(__dirname, '../travel-agency.html') + '?client=7&token=t&embed=1&shell=travel&tab=bookings';
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#agencyContent')).toContainText('Meera');
  await expect(page.locator('#tabs')).toBeHidden();
  // First request asks for slim fields (no ConvHistory); the 422 falls back to full rows.
  expect(leadUrls[0]).toContain('fields=');
  expect(decodeURIComponent(leadUrls[0])).not.toContain('ConvHistory');
  expect(leadUrls.some((u) => !new URL(u).searchParams.get('fields'))).toBe(true);
  // jsPDF is no longer loaded with the page.
  expect(await page.evaluate(() => typeof window.jspdf)).toBe('undefined');
  // …and loads on demand from the self-hosted copy, with autotable, when a PDF is built.
  // @ts-ignore
  await page.evaluate(() => loadJsPdf());
  expect(await page.evaluate(() => typeof window.jspdf?.jsPDF?.API?.autoTable)).toBe('function');
});

test('travel lead form and Leads filter list every service category', async ({ page }) => {
  await openTravel(page, { industry: 'travel', ta_enabled: 'Yes' });
  const expected = ['Package', 'Package + Hotel (Single)', 'Hotel', 'Family Resort', 'Couple Resort', 'Air Ticket', 'Ticket', 'Group Ticket', 'Visa', 'Global Visa',
    'Passport', 'Certificate Attestation', 'Saudi Services', 'Umrah and Hajj', 'Marketing Messages', 'Other Services'];
  const formValues = await page.locator('#fServiceCategory option').evaluateAll((os) => os.map((o) => o.value).filter(Boolean));
  expect(formValues).toEqual(expected);
  const filterValues = await page.locator('#leadCategoryFilter option').evaluateAll((os) => os.map((o) => o.value).filter(Boolean));
  expect(filterValues).toEqual(expected);
  // Re-applying the theme (e.g. after saving Business Setup) must not duplicate the options.
  await page.evaluate(() => { /* @ts-ignore */ applyTheme('travel'); });
  await expect(page.locator('#fServiceCategory option')).toHaveCount(expected.length + 1);
});

test('Ctrl + K searches Trips, Umrah and Travellers and opens the record in its tab', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  const searched = [];
  await openTravel(page, { industry: 'travel', ta_enabled: 'Yes', umrah_ops_enabled: 'Yes', client_name: 'Acme Travels' });
  await page.route('**/travel/search*', route => { searched.push(new URL(route.request().url()).searchParams.get('q'));
    return route.fulfill({ json: { q: 'fath', groups: [
      { key: 'umrah', label: 'Umrah bookings', items: [{ title: 'UB-000012 · Fathima Sooppy', sub: '5 days · 2026-11-30', badge: 'confirmed', open: { page: 'tvumrahops', kind: 'booking', id: 12 } }] },
      { key: 'travellers', label: 'Travellers', items: [{ title: 'FATHIMA SOOPPY', sub: 'India · +974 5550 1111', open: { page: 'profiles', kind: 'profile', id: 3 } }] }] } }); });
  await expect(page.locator('#tvSearchBtn')).toBeVisible();
  await page.keyboard.press('Control+k');
  const pal = page.locator('.tk-pal');
  await expect(pal).toBeVisible();
  await pal.locator('input').fill('fath');
  await expect(pal.locator('.gh')).toHaveText(['Umrah bookings', 'Travellers']);
  await expect(pal.locator('.it').first()).toContainText('UB-000012');
  expect(searched).toContain('fath');
  await page.keyboard.press('Enter');
  await expect(pal).toHaveCount(0);
  // The Umrah tab opens (the open request into the frame is covered in umrah-ops.spec.js: file:// pages can't share an origin here).
  await expect(page.locator('#tvUmrahOpsFrame')).toBeVisible();
  await expect(page.locator('#travelNav')).toContainText('Operations');
  // Recent searches are offered next time.
  await page.click('#tvSearchBtn');
  await expect(page.locator('.tk-pal .gh')).toHaveText(['Recent']);
  await page.keyboard.press('Escape');
  await expect(page.locator('.tk-pal')).toHaveCount(0);
});

// Regression: east of UTC, tvAddDays(d, 1) used to return d itself, so the analytics per-day loop
// never ended and froze the dashboard on load (India). Run the Today page in non-UTC zones.
for (const tz of ['Asia/Kolkata', 'Asia/Dubai', 'America/New_York']) {
  test.describe(`travel Today in ${tz}`, () => {
    test.use({ timezoneId: tz, viewport: { width: 1400, height: 900 } });
    test('loads without hanging and adds days correctly', async ({ page }) => {
      await openTravel(page, { industry: 'travel', ta_enabled: 'Yes' });
      // @ts-ignore
      expect(await page.evaluate(() => [tvAddDays('2026-12-06', 1), tvAddDays('2026-12-06', -1), tvAddDays('2026-02-28', 1)]))
        .toEqual(['2026-12-07', '2026-12-05', '2026-03-01']);
      for (const p of ['Today', 'This week', 'Last 7 days', 'This month', 'Last 30 days']) {
        await page.locator('#tvAnalytics .tva-seg button', { hasText: p }).click();
        await expect(page.locator('#tvAnalytics .tva-tile').first()).toBeVisible();
      }
      // @ts-ignore
      await page.evaluate(() => tvaSet('period', '90'));
      await expect(page.locator('#tvAnalytics')).toContainText('Inquiries per week');
    });
  });
}

test.describe('travel Today — lazy analytics', () => {
  test.use({ viewport: { width: 1400, height: 100 } });
  test('Inquiry analytics stays a skeleton until scrolled near, then fills in', async ({ page }) => {
    await openTravel(page, { industry: 'travel', ta_enabled: 'Yes' });
    const card = page.locator('#tvAnalytics');
    await page.waitForTimeout(300);
    const top = await card.evaluate((el) => el.getBoundingClientRect().top);
    expect(top).toBeGreaterThan(100 + 200); // further than the 200px look-ahead
    await expect(card.locator('.tva-sk')).toHaveCount(1);
    await card.scrollIntoViewIfNeeded();
    await expect(card.locator('.tva-tile').first()).toBeVisible();
    await expect(card.locator('.tva-sk')).toHaveCount(0);
    await expect(card).toHaveClass(/tva-in/);
  });
});

test('💰 Finance: one left menu for all accounting — Trip Accounts, Umrah, books and one Settings', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await openTravel(page, { industry: 'travel', ta_enabled: 'Yes', umrah_ops_enabled: 'Yes', umrah_finance_enabled: 'Yes', accounting_enabled: 'Yes' });
  const menu = page.locator('#travelNav .dnGroup', { hasText: 'Finance' });
  for (const p of ['tvfinance', 'tvaccounts', 'tvumrahfin', 'accounting']) await expect(menu.locator(`[data-page="${p}"]`)).toHaveCount(1);
  await expect(page.locator('#travelNav .dnGroup', { hasText: 'More' }).locator('[data-page="accounting"]')).toHaveCount(0);
  // Trip Accounts → the Finance menu sits on the left, grouped, the frame beside it.
  await page.evaluate(() => navigate('tvaccounts'));
  const bar = page.locator('#pageTvaccounts #tvFinBar');
  await expect(bar).toBeVisible();
  await expect(bar.locator('.tv-fin-g')).toHaveText(['Trips', 'Umrah', 'Books', 'Settings']);
  await expect(bar.locator('button.on .t')).toHaveText('Trip money');
  const [mb, fb] = await Promise.all([bar.boundingBox(), page.locator('#tvAccountsFrame').boundingBox()]);
  expect(mb.x + mb.width).toBeLessThanOrEqual(fb.x + 1); // menu left of the page
  await expect(page.locator('#tvAccountsFrame')).toHaveAttribute('src', /fin=1/);
  // One Settings group for everything.
  const st = bar.locator('.tv-fin-g', { hasText: 'Settings' });
  await expect(st).toHaveCount(1);
  for (const t of ['Country, currency & tax', 'Trip money rules', 'Books & accounts', 'Umrah → books link']) await expect(bar.locator('button .t', { hasText: t })).toHaveCount(1);
  // Menu → Books & accounts (Accounting settings): the books open on Settings, own bar hidden.
  await bar.locator('button', { hasText: 'Books & accounts' }).click();
  await expect(page.locator('#accountingFrame')).toHaveAttribute('src', /fin=1&tab=settings/);
  await expect(page.locator('#pageAccounting #tvFinBar button.on .t')).toHaveText('Books & accounts');
  // Menu → Umrah invoices opens Umrah & Visa Ops in finance mode on that tab.
  await page.locator('#tvFinBar button', { hasText: 'Umrah invoices' }).click();
  await expect(page.locator('#pageTvumrahops #tvFinBar button.on .t')).toHaveText('Umrah invoices');
  await expect(page.locator('#tvUmrahOpsFrame')).toHaveAttribute('src', /tab=invoices&fin=1/);
  // Menu → Reports & P&L (Travel Agency → Finance).
  await page.locator('#tvFinBar button', { hasText: 'Reports & P&L' }).click();
  await expect(page.locator('#pageAgency #tvFinBar button.on .t')).toHaveText('Reports & P&L');
  // A page inside reports where it is: the menu follows, and lists only what the role may open.
  await page.route('**/travel-accounts.html*', r => r.fulfill({ contentType: 'text/html', body: '<!doctype html><p>stub</p>' }));
  await page.evaluate(() => { const f = document.getElementById('tvAccountsFrame'); f.removeAttribute('src'); navigate('tvaccounts'); });
  await expect(page.locator('#tvAccountsFrame')).toHaveAttribute('src', /travel-accounts/);
  await page.evaluate(() => window.postMessage({ type: 'fin:at', page: 'tvaccounts', tab: 'suppliers', tabs: ['overview', 'trips', 'suppliers'], approvals: 3 }, '*'));
  await expect(page.locator('#pageTvaccounts #tvFinBar button.on .t')).toHaveText('Suppliers');
  await expect(page.locator('#tvFinBar button', { hasText: 'Month end' })).toHaveCount(0);
  // Umrah & Visa Ops itself (Operations) has no Finance menu.
  await page.evaluate(() => navigate('tvumrahops'));
  await expect(page.locator('#tvFinBar')).toHaveCount(0);
  await expect(page.locator('#pageTvumrahops')).not.toHaveClass(/tv-fin-host/);
});

test('💰 Finance: Umrah Finance only shows when it is switched on', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await openTravel(page, { industry: 'travel', ta_enabled: 'Yes', umrah_ops_enabled: 'Yes' });
  await expect(page.locator('#travelNav [data-page="tvumrahfin"]')).toHaveCount(0);
  await page.evaluate(() => navigate('tvfinance'));
  await expect(page.locator('#tvFinBar .tv-fin-g')).toHaveText(['Trips', 'Books', 'Settings']);
  await expect(page.locator('#tvFinBar button', { hasText: 'Umrah' })).toHaveCount(0);
});
