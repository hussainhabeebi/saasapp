// Fazil Desk (fazil-desk.html, fazil-desk.js, fazil-board.js), every request mocked. Who may open it is
// tested on the server in cloudflare-worker/fazil.test.js.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const file = f => 'file://' + path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../' + f);
const WORKER = 'https://leadvyne-api-proxy.leadvyne.workers.dev', OWNER = 'fazil@fazil.example', STAFF = 'riya@fazil.example';
const day = n => { const d = new Date(Date.now() + n * 864e5); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const now = () => new Date().toISOString();
const client = x => ({ Id: 9, client_name: 'fazil.ai', industry: 'travel', authentik_email: OWNER, team_emails: STAFF, team_names: JSON.stringify({ [STAFF]: 'Riya', [OWNER]: 'Fazil' }), team_permissions: '{}', custom_dashboard: 'fazil-desk', deal_currency: 'AED', ta_table_ids: '{"bookings":"ftrips"}', ...x });
const qa = (origin, destination, n, adults, children = '') => JSON.stringify({ origin, destination, travel_date: day(n), adults: String(adults), children });
const LEADS = () => [
  { Id: 41, Name: 'Aisha <img src=x onerror=window.xss=1>', Phone: '971500000001', Date: now(), Stage: '', LastCustomerMsgAt: now(), LastMsgAt: now(), QualAnswers: qa('Dubai', 'Kochi', 9, 2, '1') },
  { Id: 42, Name: 'Imran', Phone: '971500000002', Owner: STAFF, Stage: 'human_handover', Date: day(-2), TravelStatus: 'quote_sent', QualAnswers: qa('Sharjah', 'Georgia', 20, 5) },
  { Id: 43, Name: 'Rahul', Phone: '971500000003', Owner: OWNER, Stage: '', Date: day(-3), TravelStatus: 'first_call', TravelFollowUpAt: day(-1), QualAnswers: qa('Abu Dhabi', 'Jeddah', 30, 2) },
  { Id: 44, Name: 'Yusuf', Phone: '971500000004', Stage: 'won', Date: day(-9), TravelStatus: 'booking_closed', TravelStatusAt: now() },
  { Id: 45, Name: 'Leena', Phone: '971500000005', Owner: STAFF, Stage: '', Date: day(-4), TravelStatus: 'payment_pending', QualAnswers: qa('Dubai', 'Alleppey', 12, 6) },
  { Id: 46, Name: 'Sara', Phone: '971500000006', Stage: 'lost', Date: day(-40), TravelStatus: 'lost', TravelLostReason: 'Price too high' }];
const TRIPS = [
  { Id: 1, client_name: 'Yusuf', client_phone: '+971 50 000 0004', package_name: 'Umrah 7 nights', departure_date: day(4), pax: 3, currency: 'AED', sell_price: 9000, deposit: 6000, status: 'confirmed' },
  { Id: 2, client_name: 'Maya', client_phone: '971500000099', destination: 'Bali', departure_date: day(6), pax: 1, currency: 'USD', sell_price: 900, deposit: 0, status: 'advance_paid' },
  { Id: 3, client_name: 'Leena', client_phone: '971500000005', destination: 'Houseboat, Alleppey', departure_date: day(12), pax: 6, sell_price: 4200, status: 'quoted' }];
const HOME = { ok: true, role: 'manager', quotes: { waiting: 6, ending: 2 }, to_confirm: { hotel: 3, houseboat: 1, other: 0 }, money: { month: '2026-01', sales: { AED: 84000 }, margin: { AED: 11200 }, supplier_due: { AED: 17300 }, trips: 9, no_cost: 1, overdue_bills: 2 } };
// row: what the server holds for one enquiry when it is read again before a save.
async function boot(page, { me = OWNER, extra = {}, hash = '', home = HOME, allowed = true, leads = LEADS(), row = {}, saveFails = false } = {}) {
  const calls = [], errors = [], db = leads, state = { row, saveFails };
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(me => { localStorage.setItem('lv_session', 't'); localStorage.setItem('lv_me_email', me); window.open = u => { window.opened = u; }; }, me);
  await page.route('**/*', async route => {
    const req = route.request(), u = req.url();
    if (u.startsWith('file://')) return /fazil-\w+\.(html|js)|vendor\/jspdf|twa\.js|lv-impersonate\.js/.test(u) ? route.continue() : route.fulfill({ contentType: 'text/html', body: '<!DOCTYPE html><body>embedded<script>window.got=[];addEventListener("message",e=>got.push(e.data))</script></body>' });
    if (!u.startsWith(WORKER)) return route.abort();
    const p = u.slice(WORKER.length), body = req.postData() ? JSON.parse(req.postData()) : null, m = req.method(); calls.push({ m, p, body });
    if (p === '/session/me') return route.fulfill({ json: { client_id: '9', client: client(extra), email: me } });
    if (p.startsWith('/fazil/') && !allowed) return route.fulfill({ status: 403, json: { error: 'no', code: 'fd_not_enabled' } });
    if (p === '/fazil/session') return route.fulfill({ json: { ok: true, role: 'manager', sees_money: true } });
    if (p === '/fazil/home') return route.fulfill({ json: home });
    if (['/fazil/contracts', '/fazil/stays', '/fazil/quotes', '/fazil/umrah'].includes(p)) return route.fulfill({ json: { ok: true, list: [], suppliers: [], weekend: [5, 6] } });
    if (p.startsWith('/nocodb/api/v2/meta/')) return route.fulfill({ json: { columns: ['Id', 'Name', 'Phone', 'Owner', 'SharedWith', 'Date', 'Stage', 'QualAnswers', 'Destination', 'LastMsgAt', 'LastCustomerMsgAt', 'TravelStatus', 'TravelStatusAt', 'TravelStatusBy', 'TravelStatusLog', 'TravelFollowUpAt', 'TravelLostReason', 'CreatedVia', 'UpdatedAt'].map(title => ({ title })) } });
    if (p.includes('/tables/ftrips/')) return route.fulfill({ json: { list: TRIPS } });
    if (m === 'PATCH') { if (state.saveFails) return route.fulfill({ status: 503, json: { error: 'the database is busy' } }); Object.assign(db.find(l => l.Id === body.Id) || {}, body); return route.fulfill({ json: { ok: true } }); }
    if (m === 'POST' && p.includes('/records')) return route.fulfill({ json: { Id: 90 } });
    const one = decodeURIComponent(p).match(/\(Id,eq,(\d+)\)/); if (one) { const l = db.find(x => x.Id === Number(one[1])); return route.fulfill({ json: { list: [{ ...l, ...(state.row[l.Id] || {}) }] } }); }
    return route.fulfill({ json: { list: db.map(l => ({ ...l })) } });
  });
  await page.goto(file('fazil-desk.html') + hash);
  if (allowed) { await expect(page.locator('#app')).toBeVisible(); await expect.poll(() => calls.some(c => c.p === '/fazil/home')).toBe(true); await page.waitForTimeout(80); }
  return { calls, errors, state };
}
const patches = calls => calls.filter(c => c.m === 'PATCH').map(c => c.body), col = (page, k) => page.locator(`.col[data-col="${k}"]`), card = (page, t) => page.locator('.lc:not(.fd-ghost)', { hasText: t });
const kpi = (page, t) => page.locator('.kpi', { hasText: t }), mid = async l => { const b = await l.boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
async function drag(page, from, to) { const [x, y] = await mid(from.locator('.nm')), [a, b] = await mid(to); await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + 15, y + 5); await page.mouse.move(a, b, { steps: 8 }); }

test('home shows the flow, the money and today\'s work; customer text is never run', async ({ page }) => {
  const { errors } = await boot(page);
  await expect(kpi(page, 'Waiting for reply')).toContainText('1'); await expect(kpi(page, 'Quotes awaiting reply')).toContainText('6'); await expect(page.locator('#page-dashboard')).toContainText('Quotations that end in 2 days');
  await expect(kpi(page, 'Confirmed sales')).toContainText('AED\u00a084,000'); await expect(kpi(page, 'Supplier dues')).toContainText('2 bills late');
  await expect(kpi(page, 'Balance to collect')).toContainText('AED 3,000 + USD 900');            // currencies are never added together
  const n = i => page.locator('#page-dashboard .flow .dot').nth(i);
  await expect(n(0)).toHaveText('1'); await expect(n(1)).toHaveText('1'); await expect(n(4)).toHaveText('1'); await expect(n(5)).toHaveText('1'); await expect(n(7)).toHaveText('1');
  await expect(page.locator('#page-dashboard')).toContainText('Hotel bookings to confirm'); await expect(page.locator('#page-dashboard')).toContainText('Follow-ups that are late');
  await page.locator('.flow button', { hasText: 'Accept' }).click(); await expect(page.locator('.lc')).toHaveCount(1); await expect(card(page, 'Imran')).toBeVisible();
  expect(await page.evaluate(() => window.xss)).toBeUndefined(); expect(errors).toEqual([]);
});

test('an account without access is sent away and shown nothing', async ({ page }) => {
  await boot(page, { allowed: false }); await page.waitForURL(/dashboard\.html\?classic=1/);
});

test('a role that may not see money gets no sales, margin or supplier cards', async ({ page }) => {
  await boot(page, { me: STAFF, home: { ok: true, role: 'sales', to_confirm: HOME.to_confirm }, extra: { team_permissions: JSON.stringify({ [STAFF]: { role: 'agent' } }) } });
  await expect(kpi(page, 'Balance to collect')).toBeVisible(); for (const t of ['Confirmed sales', 'Margin', 'Supplier dues']) await expect(kpi(page, t)).toHaveCount(0);
  await page.click('#sideNav [data-page=pipeline]'); await expect(page.locator('.board')).toContainText('Imran'); await expect(page.locator('.board')).not.toContainText('Rahul');   // another person's
});

test('board: drag with the mouse, the column lights up, Undo puts it back', async ({ page }) => {
  await page.setViewportSize({ width: 1700, height: 900 });
  const { calls, errors } = await boot(page, { hash: '#pipeline' });
  await expect(col(page, 'lost')).toHaveClass(/shut/); await expect(col(page, 'negotiating')).toHaveClass(/shut/);    // closed and empty columns are folded
  await drag(page, card(page, 'Rahul'), col(page, 'quote_sent'));
  await expect(col(page, 'quote_sent')).toHaveClass(/drop/); await expect(page.locator('.fd-here')).toHaveText('Drop here'); await expect(page.locator('.fd-ghost')).toBeVisible();
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT + 'drag.png' });
  await page.mouse.up();
  await expect(col(page, 'quote_sent')).toContainText('Rahul'); await expect(page.locator('.overlay')).toHaveCount(0);        // dropping does not open the card
  await expect(page.locator('.toast')).toContainText('Rahul moved to Quote sent');
  expect(patches(calls)[0]).toMatchObject({ Id: 43, TravelStatus: 'quote_sent', TravelStatusBy: OWNER }); expect(JSON.parse(patches(calls)[0].TravelStatusLog)[0]).toMatchObject({ from: 'first_call', to: 'quote_sent' });
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(col(page, 'first_call')).toContainText('Rahul'); await expect.poll(() => patches(calls)[1]).toMatchObject({ Id: 43, TravelStatus: 'first_call' });
  await drag(page, card(page, 'Rahul'), col(page, 'quote_sent')); await page.keyboard.press('Escape'); await page.mouse.up();
  await page.waitForTimeout(200); expect(patches(calls)).toHaveLength(2); await expect(page.locator('.fd-ghost')).toHaveCount(0);
  await card(page, 'Rahul').locator('.nm').click(); await expect(page.locator('.overlay')).toContainText('Plan the trip'); expect(errors).toEqual([]);
});

test('board: a failed save puts the card back; a teammate\'s move is shown, not overwritten', async ({ page }) => {
  await page.setViewportSize({ width: 1700, height: 900 });
  const { calls, state } = await boot(page, { hash: '#pipeline', saveFails: true });
  await drag(page, card(page, 'Rahul'), col(page, 'quote_sent')); await page.mouse.up();
  await expect(page.locator('.toast.err')).toContainText('the database is busy'); await expect(col(page, 'first_call')).toContainText('Rahul');
  state.saveFails = false; state.row[43] = { TravelStatus: 'negotiating', TravelStatusBy: STAFF }; const n = patches(calls).length;
  await drag(page, card(page, 'Rahul'), col(page, 'quote_sent')); await page.mouse.up();
  await expect(page.locator('.toast.warn')).toContainText('Riya already moved Rahul to Negotiating'); await expect(col(page, 'negotiating')).toContainText('Rahul'); expect(patches(calls)).toHaveLength(n);
});

test('board: keyboard only, lost asks why, booked asks for the trip', async ({ page }) => {
  await page.setViewportSize({ width: 1700, height: 900 });
  const { calls } = await boot(page, { hash: '#pipeline' });
  await card(page, 'Rahul').locator('.mv').focus(); await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Negotiating', exact: true }).focus(); await page.keyboard.press('Enter');
  await expect.poll(() => patches(calls)[0]).toMatchObject({ Id: 43, TravelStatus: 'negotiating' }); await expect(card(page, 'Rahul').locator('.mv')).toBeFocused();
  await card(page, 'Imran').locator('.mv').click(); await page.getByRole('button', { name: 'Lost', exact: true }).click();
  await page.locator('.modal select').selectOption('Visa issue'); expect(patches(calls)).toHaveLength(1);
  await page.getByRole('button', { name: 'Save', exact: true }).click(); await expect.poll(() => patches(calls)[1]).toMatchObject({ Id: 42, TravelStatus: 'lost', Stage: 'lost', TravelLostReason: 'Visa issue' });
  await card(page, 'Leena').locator('.mv').click(); await page.getByRole('button', { name: 'Booking closed', exact: true }).click();
  await expect(page.locator('.modal')).toContainText('Houseboat, Alleppey'); await page.getByRole('button', { name: 'Save as booked' }).click();
  await expect.poll(() => patches(calls)[2]).toMatchObject({ Id: 45, TravelStatus: 'booking_closed', Stage: 'won' }); expect(JSON.parse(patches(calls)[2].TravelStatusLog)[0].trip).toBe(3);
  await card(page, 'Aisha').locator('.mv').click(); await page.getByRole('button', { name: 'Booking closed', exact: true }).click(); await page.locator('.modal [data-close]').last().click();
  await page.waitForTimeout(250); expect(patches(calls)).toHaveLength(3); await expect(col(page, 'new')).toContainText('Aisha');       // cancelled: nothing saved
});

test('phone: press and hold drags a card, a swipe still scrolls, nothing is wider than the screen', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }), page = await ctx.newPage(), cdp = await ctx.newCDPSession(page);
  const { calls } = await boot(page); const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
  const wide = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
  expect(await wide()).toBe(true); if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT + 'm-home.png' });
  await page.locator('#bottomNav [data-page=pipeline]').tap(); expect(await wide()).toBe(true);
  const [x, y] = await mid(card(page, 'Aisha').locator('.nm'));
  await touch('touchStart', x, y); for (let i = 1; i < 8; i++) await touch('touchMove', x - i * 25, y);
  await page.waitForTimeout(250); await touch('touchMove', x - 176, y); await touch('touchEnd');                                    // stop before lifting the finger, so it does not glide on
  await expect.poll(() => page.locator('.board').evaluate(b => b.scrollLeft)).toBeGreaterThan(20); expect(patches(calls)).toHaveLength(0);
  await page.locator('.board').evaluate(b => { b.scrollLeft = 0; }); await page.waitForTimeout(500);
  await touch('touchStart', x, y); await page.waitForTimeout(450); await expect(page.locator('.fd-ghost')).toBeVisible();
  for (let i = 1; i < 10; i++) { await touch('touchMove', x + i * 22, y + 20); await page.waitForTimeout(16); }
  await expect.poll(() => page.locator('.board').evaluate(b => b.scrollLeft)).toBeGreaterThan(200);                                   // the board follows near the edge
  await touch('touchMove', 200, y + 20); await expect(page.locator('.col.drop')).toHaveCount(1); const to = await page.locator('.col.drop').getAttribute('data-col');
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT + 'm-drag.png' });
  await touch('touchEnd'); expect(to).not.toBe('new');
  if (/booking|ticket|travelled|lost|cancel/.test(to)) await expect(page.locator('.modal')).toBeVisible(); else await expect.poll(() => patches(calls)[0]).toMatchObject({ Id: 41, TravelStatus: to });
  await ctx.close();
});

test('the side panel shows the step, the next action and the trip; Create trip carries the customer over', async ({ page }) => {
  await boot(page, { hash: '#pipeline' });
  await card(page, 'Yusuf').locator('.nm').click(); await expect(page.locator('.overlay .now')).toHaveText(/Travel/); await expect(page.locator('.overlay')).toContainText('Umrah 7 nights');
  await page.keyboard.press('Escape'); await expect(page.locator('.overlay')).toHaveCount(0); await expect(card(page, 'Yusuf').locator('.nm')).toBeFocused();
  await card(page, 'Leena').locator('.nm').click(); await expect(page.locator('.overlay .now')).toHaveText(/Trip/); await page.locator('.next [data-act=newTrip]').click();
  const src = new URL(await page.locator('#frames iframe.on').getAttribute('src'), 'file:///'); expect(JSON.parse(src.searchParams.get('open'))).toEqual({ name: 'Leena', phone: '971500000005' });
});

test('a follow-up keeps the customer in the same column and can be undone', async ({ page }) => {
  const { calls } = await boot(page, { hash: '#pipeline' });
  await card(page, 'Imran').locator('.nm').click(); await page.locator('.overlay .card [data-act=fu]').last().click(); await page.locator('.modal input[type=date]').fill(day(3)); await page.getByRole('button', { name: 'Save follow-up' }).click();
  await expect.poll(() => patches(calls)[0]).toEqual({ Id: 42, TravelFollowUpAt: day(3) }); await expect(page.locator('.overlay')).toContainText('Change follow-up');
  await page.keyboard.press('Escape'); await page.click('#sideNav [data-page=followups]'); await page.locator('.li', { hasText: 'Rahul' }).getByRole('button', { name: 'Done' }).click();
  await expect(page.locator('#page-followups')).not.toContainText('Rahul'); await page.getByRole('button', { name: 'Undo' }).click(); await expect(page.locator('#page-followups')).toContainText('Rahul');
});

test('new enquiry: mistakes beside the field, the draft is kept, a known number is not added twice', async ({ page }) => {
  const { calls } = await boot(page); const open = async () => { await page.click('#btnNew'); await page.locator('#newMenu [data-act=newLead]').click(); };
  await open(); await page.getByLabel('Customer name').fill('Noor'); await page.getByRole('button', { name: 'Save enquiry' }).click(); await expect(page.locator('[data-f=p] .er')).toContainText('WhatsApp number');
  await page.keyboard.press('Escape'); await open(); await expect(page.getByLabel('Customer name')).toHaveValue('Noor');
  await page.getByLabel('WhatsApp number').fill('+971 50 000 0003'); await page.getByRole('button', { name: 'Save enquiry' }).click(); await expect(page.locator('[data-f=p] .er')).toContainText('Rahul already has this number');
  await page.getByLabel('WhatsApp number').fill('00971 50 777 8888'); await page.getByLabel('Going to').fill('Kerala'); await page.getByRole('button', { name: 'Save enquiry' }).click();
  await expect(page.locator('.overlay')).toContainText('Noor'); expect(calls.find(c => c.m === 'POST').body).toMatchObject({ ClientId: '9', Name: 'Noor', Phone: '971507778888', Stage: 'new', Owner: OWNER, Destination: 'Kerala' });
});

test('filters are remembered; one search finds customers and trips; every page of the menu opens', async ({ page }) => {
  const { errors } = await boot(page, { hash: '#pipeline', extra: { umrah_ops_enabled: 'Yes', accounting_enabled: 'Yes' } });
  await page.locator('[data-pf=owner]').selectOption(STAFF); await expect(page.locator('.board')).toContainText('Imran'); await expect(page.locator('.board')).not.toContainText('Rahul');
  await page.click('#sideNav [data-page=dashboard]'); await page.click('#sideNav [data-page=pipeline]'); await expect(page.locator('[data-pf=owner]')).toHaveValue(STAFF); await page.click('[data-act=clear]'); await expect(page.locator('.board')).toContainText('Rahul');
  await page.fill('#topSearch', 'bali'); await expect(page.locator('#findBox')).toContainText('Maya'); await page.fill('#topSearch', '0003'); await expect(page.locator('#findBox')).toContainText('Rahul'); await page.fill('#topSearch', '');
  const pages = await page.locator('#sideNav [data-page]').evaluateAll(a => a.map(b => b.dataset.page)); expect(pages.length).toBeGreaterThan(20);
  for (const p of pages) { await page.click(`#sideNav [data-page="${p}"]`); await expect(page.locator('.page.active')).toHaveCount(1); }
  expect(errors).toEqual([]);
  // Quotations opened after a page of the same frame: moved there, not loaded a second time.
  await expect(page.locator('#frames iframe[src*="shell=travel"]')).toHaveCount(1);
});
