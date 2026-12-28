// Hospitality Skin (frontend/hospitality-skin.html + .js), every request mocked. The money of each
// booking comes worked out by the Worker (cloudflare-worker/hospitality-skin.test.js covers that).
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const pageUrl = 'file://' + path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../hospitality-skin.html');
const WORKER = 'https://leadvyne-api-proxy.leadvyne.workers.dev';
const OWNER = 'owner@stays.example', STAFF = 'riya@stays.example';
const day = n => { const d = new Date(Date.now() + n * 864e5); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const client = x => ({ Id: 7, client_name: 'Hill Stays', industry: 'hospitality', hospitality_enabled: 'Yes', hospitality_style: 'hillora', authentik_email: OWNER, team_names: JSON.stringify({ [STAFF]: 'Riya' }), team_permissions: '{}', custom_dashboard: 'hospitality', ...x });
const money = (total, received) => ({ total, extras: 0, received, refunded: 0, balance: total - received, currency: 'INR' });
const accounts = () => ({ today: day(0), methods: ['UPI', 'Cash'], properties: [],
  units: [{ id: 1, name: 'Mist Villa', active: 1, base_rate: 5000, weekend_rate: null, currency: 'INR' }, { id: 2, name: 'Tea Cottage', active: 1, base_rate: 3000, currency: 'INR' }],
  payments: [{ id: 5, booking_id: 1, kind: 'deposit', amount: 2000, method: 'UPI', ref: 'T1', status: 'paid', note: '', created_at: new Date().toISOString() }],
  bookings: [
    { id: 1, ref: 'HT-00001', unit_id: 1, lead_id: 41, guest_name: 'Anu <img src=x onerror=window.xss=1>', guest_phone: '919876543210', check_in: day(0), check_out: day(2), nights: 2, adults: 2, status: 'confirmed', currency: 'INR', total_amount: 10000, money: money(10000, 2000) },
    { id: 2, ref: 'HT-00002', unit_id: 2, guest_name: 'Binu', guest_phone: '919800000002', check_in: day(5), check_out: day(7), nights: 2, adults: 2, status: 'inquiry', currency: 'INR', total_amount: 6000, money: money(6000, 0) }] });
const flow = x => ({ active: true, style: 'hillora', bot_off: false, intro: '', intro_default: 'Hello from the hills', confirm: 'Thank you, our team will reply.', staff_phone: '', terms: '', voucher_notes: '', voucher_notes_default: 'Carry ID', ...x });
const LEADS = [
  { Id: 41, Name: 'Anu', Phone: '919876543210', Owner: '', Stage: 'won', Date: day(-3) },
  { Id: 42, Name: 'Chitra', Phone: '919800000003', Owner: STAFF, Stage: 'human_handover', Date: day(0), QualAnswers: JSON.stringify({ hillora_checkin: day(10), hillora_checkout: day(12), hillora_guests: '4', hillora_requirement: 'Pool Villa', hillora_group: 'Mixed Group', keep: 'me' }) },
  { Id: 43, Name: 'Dev', Phone: '919800000004', Owner: OWNER, Stage: '', Date: day(0), ReminderDate: day(-1) },
  { Id: 44, Name: 'Odd', Phone: '919800000005', Owner: '', Stage: 'site_visit', Date: day(-1) }];
async function boot(page, { me = OWNER, extra = {}, fl = {}, off = false, hash = '' } = {}) {
  const calls = [], errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(me => { localStorage.setItem('lv_session', 't'); localStorage.setItem('lv_me_email', me); window.open = u => { window.opened = u; }; Object.defineProperty(navigator, 'clipboard', { value: { writeText: async t => { window.copied = t; } } }); }, me);
  await page.route('**/*', async route => {
    const req = route.request(), u = req.url();
    if (u.startsWith('file://')) return /hospitality-skin\.(html|js)|dashboard-skins\.js|twa\.js|lv-impersonate\.js/.test(u) ? route.continue() : route.fulfill({ contentType: 'text/html', body: '<!DOCTYPE html><body>embedded</body>' });
    if (!u.startsWith(WORKER)) return route.abort();
    const p = u.slice(WORKER.length), body = req.postData() ? JSON.parse(req.postData()) : null;
    calls.push({ m: req.method(), p, body });
    if (p === '/session/me') return route.fulfill({ json: { client_id: '7', client: client(extra), email: me } });
    if (p === '/hospitality/skin/accounts') return off ? route.fulfill({ status: 403, json: { error: 'off', code: 'hospitality_off' } }) : route.fulfill({ json: accounts() });
    if (p === '/hospitality/skin/flow') return route.fulfill({ json: flow(body?.use ? {} : fl) });
    if (p.startsWith('/hospitality/skin/options')) return route.fulfill({ json: { header: 'Available stays', none: 'Sorry, full', details: {}, options: [1, 2].map(i => ({ unit_id: i, name: i === 1 ? 'Mist Villa' : 'Tea Cottage', type: 'Pool Villa', sleeps: 4, quote: { priced: true, nights: 2, rooms: 1, total: 10000 * i, per_night: 5000 * i, currency: 'INR' }, text: `*Option {n}* ${i === 1 ? 'Mist' : 'Tea'}` })) } });
    if (p === '/hospitality/skin/payments') return body.amount === '9000' && !body.confirm_overpay ? route.fulfill({ status: 409, json: { error: 'This is more than the balance (8000).', code: 'overpay' } }) : route.fulfill({ json: { ok: true, id: 9 } });
    if (p === '/hospitality/bookings') return route.fulfill({ json: { ok: true, Id: 1 } });
    if (p.startsWith('/nocodb/api/v2/meta/')) return route.fulfill({ json: { columns: ['Id', 'Name', 'Phone', 'Owner', 'SharedWith', 'Date', 'Stage', 'QualAnswers', 'ReminderDate', 'TravelLostReason'].map(title => ({ title })) } });
    if (p.startsWith('/nocodb/')) return route.fulfill({ json: { list: LEADS } });
    return route.fulfill({ json: { ok: true } });
  });
  await page.goto(pageUrl + hash);
  await expect(page.locator('#app')).toBeVisible();
  return { calls, errors };
}
const nav = (page, p) => page.click(`#sideNav [data-page="${p}"]`);
const patchOf = calls => calls.filter(c => c.m === 'PATCH' && c.p.startsWith('/nocodb/')).map(c => c.body);

test('dashboard: every page opens without an error, guest text is never run', async ({ page }) => {
  const { errors } = await boot(page);
  await expect(page.locator('.kpi', { hasText: 'Details received' })).toContainText('1');
  await expect(page.locator('.kpi', { hasText: 'Arriving today' })).toContainText('1');
  await expect(page.locator('.kpi', { hasText: 'Balance to collect' })).toContainText('₹8,000');   // a hold owes nothing yet
  for (const p of ['pipeline', 'followups', 'finder', 'bookings', 'library', 'reports', 'hospset']) { await nav(page, p); await expect(page.locator('#page-' + p + ' h1')).toBeVisible(); }
  expect(await page.evaluate(() => window.xss)).toBeUndefined();
  expect(errors).toEqual([]);
});

test('General Settings and Hospitality Settings are both in the menu', async ({ page }) => {
  await boot(page);
  await nav(page, 'gensettings');
  await expect(page.locator('#frames iframe.on')).toHaveAttribute('src', /dashboard\.html\?classic=1&setonly=1&page=settings/);
  await nav(page, 'hospset');
  await expect(page.locator('#page-hospset')).toContainText('The Hillora chat flow is on');
});

test('enquiries: the bot handover is "Details received"; unknown stages still show; booked asks for a booking', async ({ page }) => {
  await page.setViewportSize({ width: 2200, height: 900 });
  const { calls } = await boot(page, { hash: '#pipeline' });
  const col = k => page.locator(`.col[data-col="${k}"]`);
  await expect(col('human_handover')).toContainText('Chitra'); await expect(col('human_handover')).toContainText('Pool Villa');
  await expect(col('new')).toContainText('Dev'); await expect(col('site_visit')).toContainText('Odd');
  await page.selectOption('[data-stage="42"]', 'contacted');
  await expect.poll(() => patchOf(calls)).toEqual([{ Id: 42, Stage: 'contacted' }]);
  await page.selectOption('[data-stage="42"]', 'won');
  await expect(page.locator('.modal-bg')).toContainText('no confirmed booking');
  expect(patchOf(calls)).toHaveLength(1);
});

test('editing stay details keeps the other answers', async ({ page }) => {
  const { calls } = await boot(page, { hash: '#pipeline' });
  await page.locator('.lc[data-id="42"] b').click();
  await page.locator('.overlay [data-act="details"]').click();
  await page.fill('.modal-bg [data-k="guests"]', '6'); await page.locator('.modal-bg [data-save]').click();
  await expect.poll(() => patchOf(calls).length).toBe(1);
  expect(JSON.parse(patchOf(calls)[0].QualAnswers)).toMatchObject({ hillora_guests: '6', adults: '6', hillora_checkin: day(10), keep: 'me' });
});

test('find a stay: dates come from the chat, options are numbered as sent, and the chat opens', async ({ page }) => {
  const { calls } = await boot(page);
  await page.locator('#page-dashboard [data-act="find"]').click();
  await expect(page.locator('.stay')).toHaveCount(2);
  expect(calls.find(c => c.p.includes('/options')).p).toContain(`checkin=${day(10)}&checkout=${day(12)}&guests=4`);
  await page.uncheck('[data-pick="1"]'); await page.click('[data-act="optChat"]');
  await expect(page.locator('#frames iframe.on')).toHaveAttribute('src', /chats\.html/);
  const t = await page.evaluate(() => window.copied); expect(t).toContain('*Option 1* Tea'); expect(t).not.toContain('Mist');
});

test('a new booking is created once with its advance, and the enquiry becomes booked', async ({ page }) => {
  const { calls } = await boot(page);
  await page.locator('#page-dashboard [data-act="find"]').click();
  await page.click('[data-act="book"][data-unit="1"]');
  await expect(page.locator('[data-k="total_amount"]')).toHaveValue('10000');
  await page.fill('[data-k="advance"]', '2500'); await page.locator('.modal-bg [data-save]').click();
  await expect(page.locator('.overlay')).toBeVisible();
  expect(calls.filter(c => c.p === '/hospitality/bookings')).toHaveLength(1);
  expect(calls.find(c => c.p === '/hospitality/bookings').body).toMatchObject({ unit_id: 1, lead_id: 42, check_in: day(10), check_out: day(12), adults: 4, total_amount: 10000, rate_per_night: 5000, status: 'confirmed' });
  expect(calls.find(c => c.p === '/hospitality/skin/payments').body).toMatchObject({ booking_id: 1, kind: 'deposit', amount: 2500 });
  expect(patchOf(calls)).toEqual([{ Id: 42, Stage: 'won' }]);
});

test('payment over the balance asks before saving', async ({ page }) => {
  const { calls } = await boot(page, { hash: '#bookings' });
  await page.locator('tr', { hasText: 'HT-00001' }).locator('[data-act="pay"]').click();
  await expect(page.locator('[data-k="amount"]')).toHaveValue('8000');
  await page.fill('[data-k="amount"]', '9000'); await page.locator('.modal-bg [data-save]').click();
  await expect(page.locator('.modal-bg')).toContainText('more than the balance');
  await page.locator('.modal-bg [data-save]').click();
  await expect.poll(() => calls.filter(c => c.p === '/hospitality/skin/payments').at(-1).body.confirm_overpay).toBe(true);
});

test('another chat flow: the owner can switch to Hillora from the dashboard', async ({ page }) => {
  const { calls } = await boot(page, { fl: { active: false, style: 'hotel' } });
  await page.locator('#page-dashboard [data-act="useFlow"]').click();
  await expect.poll(() => calls.find(c => c.m === 'POST' && c.p === '/hospitality/skin/flow')?.body).toEqual({ use: true });
  await expect(page.locator('#page-dashboard [data-act="useFlow"]')).toHaveCount(0);
});

test('staff: only their enquiries, no reports or settings; without the module, no bookings', async ({ page }) => {
  await boot(page, { me: STAFF, extra: { team_permissions: JSON.stringify({ [STAFF]: { role: 'agent', modules: ['chats'] } }) }, hash: '#reports' });
  await expect(page.locator('#page-dashboard')).toBeVisible();
  for (const p of ['reports', 'gensettings', 'hospset', 'bookings', 'finder', 'calendar']) await expect(page.locator(`#sideNav [data-page="${p}"]`)).toHaveCount(0);
  await nav(page, 'pipeline');
  await expect(page.locator('.lc', { hasText: 'Chitra' })).toHaveCount(1); await expect(page.locator('.lc', { hasText: 'Dev' })).toHaveCount(0);
});

test('hospitality off: a notice, not an error', async ({ page }) => {
  const { errors } = await boot(page, { off: true, fl: { active: false, style: '' } });
  await expect(page.locator('#page-dashboard')).toContainText('Hospitality is not switched on');
  expect(errors).toEqual([]);
});

test('phone: no sideways scrolling on any page', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await boot(page);
  await expect(page.locator('#bottomNav')).toBeVisible();
  for (const p of ['dashboard', 'pipeline', 'followups', 'finder', 'bookings', 'library', 'reports', 'hospset']) {
    await page.evaluate(p => go(p), p);
    expect(await page.evaluate(() => document.querySelector('#content').scrollWidth - document.querySelector('#content').clientWidth), p).toBeLessThanOrEqual(1);
  }
});
