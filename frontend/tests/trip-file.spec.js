// 🧳 Trip file (trip-file.js on travel-agency.html → Trips) and the guest page (trip.html).
// Services timeline, totals, adding a service, 📎 fill from file, guest link, vouchers, 🧳 This week.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WORKER = 'https://leadvyne-api-proxy.leadvyne.workers.dev';
const TA = 'file://' + path.resolve(__dirname, '../travel-agency.html') + '?client=7&token=boss@x.com&tab=bookings';
const GUEST = t => 'file://' + path.resolve(__dirname, '../trip.html') + '?t=' + t;
const ids = { packages: 'tp', bookings: 'tb', cases: 'tc', itineraries: 'ti', umrah_groups: 'tu', visas: 'tv' };
const TRIP = { Id: 101, client_name: 'Ahmed Ali', client_phone: '97455501111', package_name: 'Dubai family', departure_date: '2027-01-05', pax: 4, sell_price: 9000, cost_price: 7000, status: 'confirmed', currency: 'QAR' };

function fileState() {
  return {
    trip: { trip_id: 101, name: 'Ahmed Ali', phone: '97455501111', package: 'Dubai family', depart_date: '2027-01-05', return_date: '2027-01-10', pax: 4, currency: 'QAR' },
    role: 'manager', can: { receipts: true, refunds: true, costs: true, cancel: true, supplier_payments: true, reports: true }, currency: 'QAR', share: '', today: '2026-12-14',
    services: [
      { id: 1, trip_id: 101, type: 'flight', title: 'EK 501 DXB → COK', start_date: '2027-01-05', start_time: '08:30', ref: 'PNR1', confirm_status: 'confirmed', mode: 'agent', cost: 3000, sell: 3300, supplier_id: 4, supplier_name: 'Emirates', guest_visible: true, pay: { state: 'paid', amount: 3000 }, cost_line_id: 9 },
      { id: 2, trip_id: 101, type: 'hotel', title: 'Rove Downtown', start_date: '2027-01-06', end_date: '2027-01-10', confirm_status: 'requested', mode: 'principal', cost: 2000, sell: 2600, supplier_id: 5, supplier_name: 'Rove Hotels', guest_visible: true, supplier_due: '2027-01-01', pay: { state: 'not_posted', due: '2027-01-01', overdue: false } },
    ],
    totals: { sell: 5900, cost: 5000, margin: 900, margin_pct: 15.25, commission: 300, to_confirm: 1, confirmed: 1, count: 2 },
    accounts: { recorded: true, sales: 5900, costs: 5000, vat: 0, profit: 900, margin_pct: 15.25, received: 2000, balance: 3900, fx_diff: 0, fc_currency: '', fc_balance: 0, invoice_no: 'TINV-0007', closed: false },
    sync: { mode: 'auto', hand_made: 0, pending: 0, cost_pending: 0 },
    money: [{ id: 1, no: 'TRC-0001', kind: 'receipt', amount: 2000, method: 'Cash', date: '2026-12-01', status: 'posted' }], supplier_money: [],
    plan: null, due: { date: '2027-01-05', amount: 3900, label: 'Balance before travel', overdue: false }, wallet: 0, credit_notes: [],
    agent: null, agents: ['Kerala Trade Partners'], tax: { on: true, name: 'VAT', confirmed: null }, methods: ['Cash', 'Card', 'Bank transfer', 'Customer credit'], credit_method: 'Customer credit',
    suppliers: [{ id: 4, name: 'Emirates' }, { id: 5, name: 'Rove Hotels' }], types: [],
  };
}

async function backend(page) {
  const client = { Id: 7, client_name: 'Sky Travels', ta_enabled: 'Yes', ta_table_ids: JSON.stringify(ids), authentik_email: 'boss@x.com', quote_accent_color: '#0369A1' };
  const F = fileState(), sent = [];
  await page.route('**/*', async route => {
    const req = route.request(), url = req.url();
    if (url.startsWith('file://')) return route.continue();
    if (!url.startsWith(WORKER)) return route.abort();
    const u = new URL(url), p = u.pathname;
    const body = req.postData() ? JSON.parse(req.postData()) : null;
    if (body) sent.push([p, body]);
    if (p.startsWith('/umrah-ops/') || p.startsWith('/packages-pro/')) return route.fulfill({ json: { available: true, enabled: false } });
    if (p.endsWith('/records/7')) return route.fulfill({ json: client });
    if (p.includes('/meta/')) return route.fulfill({ status: 404, json: { msg: 'Not found' } });
    if (p.includes('/tables/tb/records')) return route.fulfill({ json: { list: [TRIP] } });
    if (p === '/travel-acc/trips/sync') return route.fulfill({ json: { ok: true } });
    if (p === '/travel-acc/me') return route.fulfill({ json: { min_margin_pct: 0 } });
    if (p === '/trip-file/trip') return route.fulfill({ json: F });
    if (p === '/trip-file/service') {
      const id = body.id || F.services.length + 1;
      const row = { ...F.services.find(s => s.id === id), ...body, id, sell: Number(body.sell) || 0, cost: Number(body.cost) || 0, pay: { state: 'none' } };
      F.services = [...F.services.filter(s => s.id !== id), row].sort((a, b) => (a.start_date || '9').localeCompare(b.start_date || '9'));
      F.totals.count = F.services.length;
      return route.fulfill({ json: { ok: true, id, service: row } });
    }
    if (p === '/trip-file/rate') return route.fulfill({ json: { from: u.searchParams.get('from'), to: 'QAR', rate: 3.64 } });
    if (p === '/trip-file/service/cancel') {
      const sv = F.services.find(s => s.id === body.id);
      Object.assign(sv, { confirm_status: 'cancelled', cancel: { charge: Number(body.customer_charge), penalty: Number(body.supplier_penalty), reason: body.reason, credit_note: 'TCN-0001', credit: 2600 - Number(body.customer_charge) } });
      return route.fulfill({ json: { ok: true, books: { mode: 'auto', added: 0, changed: 2, removed: 0, pending: 0, blocked: [], notes: [] }, credit_note: { no: 'TCN-0001', amount: 2300 }, customer_owed: 300, supplier_owes: null } });
    }
    if (p === '/travel-acc/money') return route.fulfill({ json: { ok: true, id: 9, no: 'TRC-0002', status: 'posted' } });
    if (p === '/trip-file/read') return route.fulfill({ json: { ok: true, services: [{ type: 'transfer', title: 'Airport → hotel', start_date: '2027-01-05', start_time: '11:00', supplier_name: 'Fast Cars', ref: 'TR9', confirm_status: 'confirmed' }] } });
    if (p === '/trip-file/share') { F.share = 'a'.repeat(32); return route.fulfill({ json: { ok: true, token: F.share } }); }
    if (p === '/trip-file/board') return route.fulfill({ json: { days: 7, to_confirm: [{ trip_id: 101, type: 'hotel', title: 'Rove Downtown', guest: 'Ahmed Ali', confirm_status: 'requested', start_date: '2027-01-06' }], starting: [], payments: [{ trip_id: 101, type: 'hotel', title: 'Rove Downtown', guest: 'Ahmed Ali', amount: 2000, pay: { due: '2027-01-01', overdue: true } }] } });
    return route.fulfill({ json: { list: [] } });
  });
  return { F, sent };
}

test('Trips row opens the trip file: timeline, totals, pay state, add a service', async ({ page }) => {
  const { sent } = await backend(page);
  await page.goto(TA, { waitUntil: 'domcontentloaded' });
  const row = page.locator('.booking-row', { hasText: 'Ahmed Ali' });
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: '🧳 Trip file' }).click();
  const m = page.locator('#modalTripFile');
  await expect(m).toHaveClass(/open/);
  await expect(m.locator('.tpf-sum')).toContainText('QAR 5,900');
  await expect(m.locator('.tpf-sum')).toContainText('15.25%');
  await expect(m.locator('.tpf-sum')).toContainText('QAR 3,900'); // balance due
  await expect(m.locator('.tpf-sum')).toContainText('by');
  await expect(m).toContainText('EK 501 DXB → COK');
  await expect(m).toContainText('Supplier paid');
  await expect(m).toContainText('Pay supplier by');
  await expect(m).toContainText('not confirmed by your CA');
  // The trip is synced to Trip Accounts before the file is read.
  expect(sent.some(([p, b]) => p === '/travel-acc/trips/sync' && b.trips[0].Id === 101)).toBe(true);

  await m.getByRole('button', { name: '+ Add service' }).first().click();
  await m.locator('#tpfType').selectOption('houseboat');
  await m.locator('#tpfTitleIn').fill('Alleppey houseboat');
  await m.locator('#tpfSd').fill('2027-01-07');
  await m.locator('#tpfSup').fill('Lake Cruises');
  await m.locator('#tpfsell').fill('400');
  await m.locator('#tpfcost').fill('80');
  // A USD cost: today's rate is suggested and the amount in QAR shown.
  await m.locator('#tpfcostCur').selectOption('USD');
  await expect(m.locator('#tpfcostRate')).toHaveValue('3.64');
  await expect(m.locator('#tpfcostBase')).toContainText('QAR 291.2');
  await m.locator('#tpfGv').uncheck();
  await m.getByRole('button', { name: 'Save' }).click();
  await expect(m).toContainText('Alleppey houseboat');
  const saved = sent.find(([p, b]) => p === '/trip-file/service' && b.title === 'Alleppey houseboat')[1];
  expect(saved).toMatchObject({ trip_id: 101, type: 'houseboat', supplier_name: 'Lake Cruises', sell: '400', cost: '80', cost_currency: 'USD', cost_rate: '3.64', sell_currency: '', guest_visible: false });
});

test('status pill saves; cancelling a service: charge, penalty, credit note, keep as credit', async ({ page }) => {
  const { sent } = await backend(page);
  await page.goto(TA, { waitUntil: 'domcontentloaded' });
  await page.evaluate(() => tpOpen(101));
  const m = page.locator('#modalTripFile');
  await expect(m).toContainText('Rove Downtown');
  await m.locator('.tpf-svc', { hasText: 'Rove Downtown' }).locator('select.tpf-pill').selectOption('confirmed');
  await expect.poll(() => sent.filter(([p, b]) => p === '/trip-file/service' && b.id === 2 && b.confirm_status === 'confirmed').length).toBe(1);
  await expect(m.locator('.tpf-svc', { hasText: 'Rove Downtown' }).locator('select.tpf-pill')).toHaveValue('confirmed');
  await m.locator('.tpf-svc', { hasText: 'Rove Downtown' }).getByRole('button', { name: '❌ Cancel' }).click();
  await expect(m).toContainText('The books follow');
  await m.locator('#tpcCharge').fill('300');
  await m.locator('#tpcPen').fill('200');
  await m.locator('#tpcWhy').fill('Guest unwell');
  await m.getByRole('button', { name: 'Cancel the service' }).click();
  await expect(m).toContainText('TCN-0001');
  expect(sent.find(([p]) => p === '/trip-file/service/cancel')[1]).toMatchObject({ id: 2, customer_charge: '300', supplier_penalty: '200', reason: 'Guest unwell' });
  await m.getByRole('button', { name: /Keep as credit/ }).click();
  await expect(m.locator('#tpmMethod')).toHaveValue('Customer credit');
  await expect(m.locator('#tpmAmt')).toHaveValue('300');
  await m.locator('#tpmNote').fill('Hotel cancelled — next trip');
  await m.getByRole('button', { name: 'Save' }).click();
  await expect.poll(() => sent.filter(([p, b]) => p === '/travel-acc/money' && b.kind === 'refund' && b.method === 'Customer credit').length).toBe(1);
});

test('💰 Money: balance due, payment in the guest\'s currency, sub-agent', async ({ page }) => {
  const { sent } = await backend(page);
  await page.goto(TA, { waitUntil: 'domcontentloaded' });
  await page.evaluate(() => tpOpen(101, 'money'));
  const m = page.locator('#modalTripFile');
  await expect(m).toContainText('Balance before travel');
  await expect(m).toContainText('TRC-0001');
  await expect(m).toContainText('TINV-0007');
  await m.getByRole('button', { name: '+ Record payment' }).click();
  await m.locator('#tpmFc').selectOption('AED');
  await expect(m.locator('#tpmRate')).toHaveValue('3.64');
  await m.locator('#tpmFcAmt').fill('1000');
  await m.locator('#tpmRate').fill('0.99');
  await m.getByRole('button', { name: 'Save' }).click();
  await expect.poll(() => sent.filter(([p]) => p === '/travel-acc/money').length).toBe(1);
  expect(sent.find(([p]) => p === '/travel-acc/money')[1]).toMatchObject({ kind: 'receipt', trip_id: 101, fc_currency: 'AED', fc_amount: 1000, fx_rate: 0.99 });
  await m.locator('select[aria-label="Sub-agent"]').selectOption('Kerala Trade Partners');
  await expect.poll(() => sent.filter(([p, b]) => p === '/travel-acc/trip/meta' && b.agent === 'Kerala Trade Partners').length).toBe(1);
});

test('📎 fill from file proposes services to accept', async ({ page }) => {
  const { sent } = await backend(page);
  await page.goto(TA, { waitUntil: 'domcontentloaded' });
  await page.evaluate(() => tpOpen(101));
  const m = page.locator('#modalTripFile');
  await expect(m).toContainText('EK 501');
  await m.locator('input[type=file]').setInputFiles({ name: 'ticket.png', mimeType: 'image/png', buffer: Buffer.from('89504e47', 'hex') });
  await expect(m).toContainText('Found in the file');
  await expect(m).toContainText('Airport → hotel');
  await m.getByRole('button', { name: 'Add selected' }).click();
  await expect(m.locator('.tpf-svc', { hasText: 'Airport → hotel' })).toBeVisible();
  const read = sent.find(([p]) => p === '/trip-file/read')[1];
  expect(read.mime).toBe('image/png');
  expect(sent.some(([p, b]) => p === '/trip-file/service' && b.title === 'Airport → hotel' && b.ref === 'TR9')).toBe(true);
});

test('guest link and a voucher PDF', async ({ page }) => {
  await backend(page);
  await page.goto(TA, { waitUntil: 'domcontentloaded' });
  await page.evaluate(() => tpOpen(101));
  const m = page.locator('#modalTripFile');
  await m.getByRole('button', { name: '🔗 Guest link' }).click();
  await expect(m.locator('.tpf-link input')).toHaveValue(/trip\.html\?t=a{32}$/);
  await expect(m.locator('.tpf-link a', { hasText: 'WhatsApp' })).toHaveAttribute('href', /wa\.me\/97455501111/);
  const dl = page.waitForEvent('download');
  await m.locator('.tpf-svc', { hasText: 'EK 501' }).getByRole('button', { name: '🎫 Voucher' }).click();
  expect((await dl).suggestedFilename()).toBe('voucher-T101-1.pdf');
});

test('🧳 This week from the Trips header', async ({ page }) => {
  await backend(page);
  await page.goto(TA, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: '🧳 This week' }).click();
  const b = page.locator('#modalTripBoard');
  await expect(b).toContainText('To confirm');
  await expect(b).toContainText('Rove Downtown');
  await expect(b).toContainText('overdue');
  await b.locator('.r', { hasText: 'Rove Downtown' }).first().click();
  await expect(page.locator('#modalTripFile')).toHaveClass(/open/);
});

test('guest page: agency, itinerary, payment; bad link explains itself', async ({ page }) => {
  await page.route('**/*', async route => {
    const url = route.request().url();
    if (url.startsWith('file://')) return route.continue();
    if (url.includes('/trip-file/public?t=good')) return route.fulfill({ json: {
      agency: { name: 'Sky Travels', logo: '', accent: '#AA3300', address: 'Doha, Qatar' }, currency: 'QAR',
      trip: { name: 'Ahmed Ali', package: 'Dubai family', depart_date: '2027-01-05', return_date: '2027-01-10', pax: 4, ref: 'T101' },
      services: [{ type: 'flight', title: 'EK 501', start_date: '2027-01-05', start_time: '08:30', confirmed: true, ref: 'PNR1' }, { type: 'hotel', title: 'Rove', start_date: '2027-01-06', confirmed: false, ref: '', note: 'Check-in from 3 pm' }],
      money: { total: 9000, paid: 4000, balance: 5000 } } });
    if (url.includes('/trip-file/public')) return route.fulfill({ status: 404, json: { error: 'This link is not valid.' } });
    return route.abort();
  });
  await page.goto(GUEST('good'));
  await expect(page.locator('h1')).toHaveText('Dubai family');
  await expect(page.locator('body')).toContainText('Confirmed · PNR1');
  await expect(page.locator('body')).toContainText('Being arranged');
  await expect(page.locator('body')).toContainText('Check-in from 3 pm');
  await expect(page.locator('body')).toContainText('QAR 5,000');
  await expect(page.getByRole('button', { name: '🎫 Voucher' })).toHaveCount(1);
  await page.goto(GUEST('bad'));
  await expect(page.locator('h1')).toHaveText('Trip not found');
});
