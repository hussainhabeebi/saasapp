// 💰 Travel Agency → Finance (travel-agency.html renderTaFinance): trip-wise revenue / cost / profit,
// line of business filter, monthly P&L with office expenses, and Excel export in several formats.
// Trip Accounts' recorded figures (GET /travel-acc/finance) win over a booking's quoted prices.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WORKER = 'https://leadvyne-api-proxy.leadvyne.workers.dev';
const TA = tab => 'file://' + path.resolve(__dirname, '../travel-agency.html') + `?client=7&token=boss@x.com&tab=${tab}`;
const ids = { packages: 'tp', bookings: 'tb', cases: 'tc', itineraries: 'ti', umrah_groups: 'tu', visas: 'tv', car_bookings: 'tcb' };
const y = new Date().getUTCFullYear();
const d = (m, dd = 10) => `${y}-${String(m).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;

const BOOKINGS = [
  // Recorded in Trip Accounts: flight + hotel lines → real figures, split by line.
  { Id: 1, client_name: 'Shabina Ummer', client_phone: '55501111', package_name: 'Baku 7 days', departure_date: d(1), sell_price: 1250, cost_price: 0, deposit: 500, status: 'confirmed', created_at: d(1, 2) },
  // Quoted only.
  { Id: 2, client_name: 'Adiva Shifas', client_phone: '55502222', package_name: 'Georgia 5 days', departure_date: d(2), sell_price: 930, cost_price: 600, deposit: 930, status: 'confirmed', created_at: d(1, 3) },
  { Id: 3, client_name: 'Flight Only', package_name: 'DOH-COK', service: 'flight', departure_date: d(2, 15), sell_price: 800, cost_price: 700, status: 'confirmed', created_at: d(2, 1) },
  { Id: 4, client_name: 'Cancelled Guy', package_name: 'Turkey', departure_date: d(2), sell_price: 4000, cost_price: 3000, status: 'cancelled' },
];
const CASES = [{ Id: 9, client_name: 'Visa Customer', type: 'visa', fee: 300, status: 'open', due_date: d(1, 20), created_at: d(1, 18) }];
const CARS = [{ Id: 5, customer_name: 'Car Renter', car_name: 'Camry', days: 3, total_amount: 450, pickup_date: d(2, 5), status: 'confirmed' }];
const FIN = {
  currency: 'QAR',
  lines: [
    { trip_id: 1, type: 'sale', product: 'flight', amount: 700, date: d(1, 2), status: 'active' },
    { trip_id: 1, type: 'sale', product: 'hotel', amount: 600, date: d(1, 2), status: 'active' },
    { trip_id: 1, type: 'cost', product: 'flight', amount: 620, date: d(1, 2), status: 'active' },
    { trip_id: 1, type: 'cost', product: 'hotel', amount: 400, date: d(1, 2), status: 'active' },
  ],
  trips: [{ trip_id: 1, customer: 'Shabina Ummer', depart: d(1), received: 500, balance: 800 }],
  expenses: [{ date: d(2, 1), category: 'Rent', amount: 200, status: 'posted' }],
};

async function backend(page, extra = {}) {
  const client = { ...extra, Id: 7, client_name: 'Al Test Tours', ta_enabled: 'Yes', ta_table_ids: JSON.stringify(ids), authentik_email: 'boss@x.com', deal_currency: 'QAR' };
  await page.route('**/*', async route => {
    const req = route.request(), url = req.url();
    if (url.startsWith('file://')) return route.continue();
    // A stand-in for the Excel library that records what would be written.
    if (url.includes('cdnjs.cloudflare.com/ajax/libs/xlsx')) return route.fulfill({ contentType: 'application/javascript', body:
      `window.XLSX={utils:{book_new:()=>({sheets:[]}),aoa_to_sheet:a=>({aoa:a}),book_append_sheet:(wb,ws,n)=>wb.sheets.push([n,ws.aoa])},writeFile:(wb,name)=>{window.__xlsx={name,sheets:wb.sheets};}};` });
    if (!url.startsWith(WORKER)) return route.abort();
    const u = new URL(url);
    if (u.pathname === '/travel-acc/finance') return route.fulfill({ json: FIN });
    if (u.pathname === '/umrah-ops/fin/report') return route.fulfill({ json: { title: 'Trip profitability', columns: ['Date','Trip','Package','Pax','Visas','Sales','Direct costs','Visa cost','Hamla share','Commission','Total costs','Gross profit','Estimated profit','Costs basis'],
      rows: [[d(2, 20), 'UM-07', 'Umrah 10 days', 30, 30, 9000, 5000, 900, 600, 0, 6500, 2500, 2400, 'Actual'], ['Total', '', '', 30, 30, 9000, 5000, 900, 600, 0, 6500, 2500, 2400, '']] } });
    if (u.pathname.startsWith('/umrah-ops/') || u.pathname.startsWith('/packages-pro/')) return route.fulfill({ json: { available: true, enabled: false } });
    if (u.pathname.endsWith('/records/7')) return route.fulfill({ json: client });
    if (u.pathname.includes('/meta/')) return route.fulfill({ status: 404, json: { msg: 'Not found' } });
    if (u.pathname.includes('/tables/tb/records')) return route.fulfill({ json: { list: BOOKINGS } });
    if (u.pathname.includes('/tables/tc/records')) return route.fulfill({ json: { list: CASES } });
    if (u.pathname.includes('/tables/tcb/records')) return route.fulfill({ json: { list: CARS } });
    return route.fulfill({ json: { list: [] } });
  });
}

test('Finance: lines of business, trip-wise profit, monthly P&L and Excel export', async ({ page }) => {
  test.skip(new Date().getUTCMonth() < 1, 'needs two months of this year behind us');
  await backend(page);
  await page.goto(TA('finance'), { waitUntil: 'domcontentloaded' });
  const app = page.locator('#agencyContent');
  await expect(app).toContainText('By line of business');
  await expect(app).toContainText('Trip Accounts');   // the recorded figures arrived
  // Revenue: 1300 (recorded trip) + 930 + 800 + 300 visa + 450 car = 3780; cancelled booking left out.
  await expect(app.locator('.stat').first()).toContainText('3,780');
  const lines = page.locator('#finLines');
  for (const l of ['Air ticket', 'Hotel', 'Package', 'Visa', 'Rental & transport']) await expect(lines).toContainText(l);
  await expect(lines.locator('tr', { hasText: 'Air ticket' })).toContainText('1,500');   // 700 recorded + 800 quoted
  // Net profit = gross (3780 − 2320) − rent 200.
  await expect(app.locator('.stat', { hasText: 'Net profit' })).toContainText('1,260');

  // Overview: insights, collections, top customers and the monthly chart.
  await expect(page.locator('#finInsights')).toContainText('Rental & transport made the most profit');
  await expect(page.locator('#finInsights')).toContainText('Air ticket has the thinnest margin');
  await expect(page.locator('#finCollect')).toContainText('1,430'); await expect(page.locator('#finCollect')).toContainText('2,050');
  await expect(page.locator('#finTopCust')).toContainText('Shabina Ummer');
  await expect(page.locator('#finChart svg')).toBeVisible();
  // Line chips carry their counts; an insight opens the trips of that line.
  await expect(page.locator('[data-finline="Air ticket"]')).toContainText('2');
  await page.locator('#finInsights .fx-ins', { hasText: 'thinnest margin' }).click();
  await expect(page.locator('[data-finline="Air ticket"]')).toHaveClass(/on/);
  await expect(page.locator('#finTrips tbody tr')).toHaveCount(2);
  await page.click('[data-finline=""]'); await page.click('[data-finview="summary"]');
  // Period chips: last year has nothing → a friendly empty state with a way back.
  await page.click('[data-finperiod="last_year"]');
  await expect(page.locator('.fx-empty').first()).toContainText('Nothing in this period');
  await page.click('[data-finperiod="this_year"]');

  // Trip-wise: the recorded trip shows its real cost, not the quote.
  await page.click('[data-finview="trips"]');
  const shabina = page.locator('#finTrips tr', { hasText: 'Shabina Ummer' });
  await expect(shabina).toContainText('1,300'); await expect(shabina).toContainText('1,020'); await expect(shabina).toContainText('280');
  await expect(shabina).toContainText('Air ticket + Hotel');
  await expect(page.locator('#finTrips')).not.toContainText('Cancelled Guy');

  // One line of business: only visa.
  await page.click('[data-finline="Visa"]');
  await expect(page.locator('#finTrips tbody tr')).toHaveCount(1);
  await expect(page.locator('#finTrips')).toContainText('Visa Customer');
  // Hotel only: the mixed trip counts just its hotel part.
  await page.click('[data-finline="Hotel"]');
  await expect(page.locator('#finTrips tbody tr')).toHaveCount(1);
  await expect(page.locator('#finTrips tbody tr')).toContainText('600');
  await page.click('[data-finline=""]');

  // Monthly P&L.
  await page.click('[data-finview="pl"]');
  const pl = page.locator('#finPL');
  await expect(pl).toContainText('Total revenue'); await expect(pl).toContainText('Gross profit');
  await expect(pl).toContainText('Rent'); await expect(pl).toContainText('Net profit');
  await expect(pl.locator('tr', { hasText: 'Total revenue' })).toContainText('3,780');

  // Excel: full workbook with five sheets, and a P&L-only file.
  await page.click('text=Export to Excel');
  await page.click('#finExportPop >> text=Full workbook');
  await expect.poll(() => page.evaluate(() => window.__xlsx?.sheets.map(s => s[0]).join(','))).toBe('Summary,Trip-wise,Monthly P&L,By line,Ledger');
  const trips = await page.evaluate(() => window.__xlsx.sheets[1][1]);
  expect(trips[0]).toEqual(expect.arrayContaining(['Customer', 'Line of business', 'Revenue', 'Cost', 'Profit', 'Margin %']));
  await page.click('text=Export to Excel');
  await page.click('#finExportPop >> text=Monthly P&L (.xlsx)');
  await expect.poll(() => page.evaluate(() => window.__xlsx.sheets.length)).toBe(1);
  expect(await page.evaluate(() => window.__xlsx.name)).toContain('finance-pl');
  // CSV of the current view.
  await page.click('text=Export to Excel');
  const dl = page.waitForEvent('download');
  await page.click('#finExportPop >> text=Current view');
  expect((await dl).suggestedFilename()).toMatch(/finance-pl.*\.csv$/);
});

test('Finance: Umrah Finance trips join the report; a trip row opens Trip Accounts on that trip', async ({ page }) => {
  test.skip(new Date().getUTCMonth() < 1, 'needs two months of this year behind us');
  await backend(page, { umrah_ops_enabled: 'Yes', umrah_finance_enabled: 'Yes' });
  await page.goto(TA('finance'), { waitUntil: 'domcontentloaded' });
  const lines = page.locator('#finLines');
  await expect(lines.locator('tr', { hasText: 'Umrah & Hajj' })).toContainText('9,000');
  await expect(lines.locator('tr', { hasText: 'Umrah & Hajj' })).toContainText('2,500');
  await expect(page.locator('.stat').first()).toContainText('12,780');   // 3780 + 9000, no double "Total" row
  await page.click('[data-finview="trips"]');
  await expect(page.locator('#finTrips tr', { hasText: 'UM-07' })).toContainText('Umrah Finance');
  // Opened outside the dashboard, a trip row opens Trip Accounts on that trip in a new tab.
  const popup = page.waitForEvent('popup');
  await page.locator('#finTrips tr', { hasText: 'Shabina Ummer' }).click();
  expect((await popup).url()).toContain('travel-accounts.html');
});

test('Finance: until Finance is set up, a banner opens the setup screen', async ({ page }) => {
  FIN.setup_needed = true;
  try {
    await backend(page);
    await page.goto(TA('finance'), { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#finSetupBanner')).toContainText('Set up Finance');
    const popup = page.waitForEvent('popup');
    await page.click('#finSetupBanner >> text=Start setup');
    expect((await popup).url()).toMatch(/travel-accounts\.html.*tab=setup/);
  } finally { delete FIN.setup_needed; }
});
