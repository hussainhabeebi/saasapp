// 👥 KMC group bookings on the screens: create, pay once, name later, add three, cancel one, settle. The real
// Worker modules answer on in-memory SQLite. Phone width throughout.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sqliteD1 } from '../../cloudflare-worker/umrah-test-env.js';
import { handleKmc } from '../../cloudflare-worker/kmc-trips.js';
const file = p => 'file://' + path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', p), WORKER = 'https://leadvyne-api-proxy.leadvyne.workers.dev', OWNER = 'owner@kmc.example';
async function open(page, size = { width: 390, height: 844 }) {
  const env = { DB: sqliteD1() }, c = { Id: 9, client_name: 'KMC', industry: 'travel', ta_enabled: 'Yes', authentik_email: OWNER, custom_dashboard: 'kmc', team_permissions: '{}' }, errors = []; page.on('pageerror', e => errors.push(e.message));
  const lead = { Id: 5, Name: 'Meera Nair', Phone: '919847000032', Date: new Date().toISOString(), Stage: 'new' };
  const crm = { getLead: async () => lead, leadByPhone: async () => null, listLeads: async () => [lead], packages: async () => [], patchLeads: async () => {}, chatEvent: async () => {}, sendDocument: async () => ({ ok: true, via: 'chat', url: '' }) };
  const deps = { requireSession: async () => ({ cid: '9', email: OWNER }), getClient: async () => c, crm, json: (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'Content-Type': 'application/json' } }) };
  await page.addInitScript(me => { localStorage.setItem('lv_session', me); localStorage.setItem('lv_me_email', me); window.print = () => {}; }, OWNER); await page.setViewportSize(size);
  await page.route('**/*', async route => {
    const req = route.request(), u = new URL(req.url()), p = u.pathname; if (u.protocol === 'file:') return route.continue(); if (!u.href.startsWith(WORKER)) return route.abort();
    if (p.startsWith('/kmc/')) { const r = await handleKmc(new Request(u.href, { method: req.method(), headers: { Authorization: 'Bearer x' }, body: req.method() === 'GET' ? undefined : req.postData() }), env, deps); return route.fulfill({ status: r.status, contentType: 'application/json', body: await r.text() }); }
    if (p === '/session/me') return route.fulfill({ json: { client_id: '9', client: c, email: OWNER } });
    return route.fulfill({ json: { list: [lead], columns: [], pageInfo: { isLastPage: true } } });
  });
  await page.goto(file('kmc.html') + '?app=1#ledger'); await expect(page.locator('#app')).toBeVisible();
  await page.evaluate(async () => { const t = await kmc('/trips', { name: 'Kashmir Tulip Bloom' }); await kmc('/departures', { trip_id: t.id, code: 'KTB-01', depart_date: addDays(todayStr(), 60), capacity: 12 }); await loadKmc(); render(); });
  return { errors };
}
const F = (page, k) => page.locator(`.modal [data-k="${k}"]`), save = page => page.locator('.modal [data-save]').click(), dr = page => page.locator('.drawer'), fits = page => page.evaluate(() => { const d = document.querySelector('.modal-b') || document.querySelector('.drawer-b') || document.body; return d.scrollWidth <= d.clientWidth + 1; });
async function create(page, n = 5) {
  await page.getByRole('button', { name: 'Group booking' }).click(); await F(page, 'departure_id').selectOption({ index: 1 }); await F(page, 'name').fill('Anu Thomas'); await F(page, 'phone').fill('9847000001');
  await F(page, 'adults').fill(String(n)); await F(page, 'rate').fill('25000'); await F(page, 'names').fill('Biju, 9847000002\nChitra'); await expect(page.locator('[data-live="rate"]')).toContainText(`${n} × ₹25,000 = ₹${(n * 25000).toLocaleString('en-IN')}`);
}
test('a group from start to finish on a phone', async ({ page }) => {
  const { errors } = await open(page); await create(page); expect(await fits(page)).toBe(true); await save(page);
  await expect(dr(page)).toContainText('KMC-G-00001'); await expect(dr(page).locator('.kv').first()).toContainText('₹1,25,000'); await expect(dr(page).getByRole('button', { name: 'Add 2 names' })).toBeVisible(); expect(await fits(page)).toBe(true);
  await dr(page).getByRole('button', { name: 'Record payment' }).first().click(); await F(page, 'amount').fill('50000'); await expect(page.locator('.modal')).toContainText('₹50,000 is shared equally: about ₹10,000 for each passenger');
  await F(page, 'method').selectOption('Cash'); await F(page, 'verify').check(); await save(page); await expect(page.locator('.toast', { hasText: 'Verified' })).toBeVisible(); await expect(page.locator('.modal [data-send]')).toBeVisible(); await page.locator('.modal [data-close]').first().click(); await expect(page.locator('.modal')).toHaveCount(0);
  await expect(dr(page).locator('tr[data-pax]')).toHaveCount(5); await expect(dr(page).locator('tr[data-pax]').nth(2)).toContainText('₹10,000');
  await dr(page).getByRole('button', { name: 'Add passengers' }).click(); await F(page, 'adults').fill('3'); await expect(page.locator('[data-live="rate"]')).toContainText('5 → 8 passengers · group total ₹1,25,000 → ₹2,00,000'); await save(page);
  await expect(dr(page).locator('tr[data-pax]')).toHaveCount(8); await expect(dr(page).locator('tr[data-pax]').first()).toContainText('₹6,250'); await expect(dr(page).locator('.kv').first()).toContainText('₹1,50,000');
  await dr(page).getByRole('button', { name: 'Add 5 names' }).click(); await F(page, 'names').fill('Deepa\nEby'); await save(page); await expect(dr(page)).toContainText('Eby'); await expect(dr(page).getByText('Name to add')).toHaveCount(3);
  await dr(page).locator('tr[data-pax]', { hasText: 'Biju' }).click(); await expect(dr(page)).toContainText("Biju's share"); await dr(page).getByRole('button', { name: 'Cancel booking' }).click();
  await expect(page.locator('.modal')).toContainText('other 7 passengers stay booked'); await F(page, 'charge').fill('1250'); await expect(page.locator('[data-live="charge"]')).toContainText('refundable ₹5,000'); await F(page, 'reason').fill('Ill'); await save(page);
  const card = page.locator('#settleCard'); await expect(card).toContainText('Still refundable₹5,000'); expect(await fits(page)).toBe(true);
  await card.getByRole('button', { name: 'Refund' }).click(); await F(page, 'amount').fill('2000'); await F(page, 'method').selectOption('Cash'); await save(page); await expect(card).toContainText('Still refundable₹3,000');
  await card.getByRole('button', { name: 'Transfer to a passenger' }).click(); await F(page, 'to_passenger_id').selectOption({ label: await F(page, 'to_passenger_id').locator('option', { hasText: 'Chitra' }).textContent() }); await F(page, 'amount').fill('1000'); await save(page);
  await card.getByRole('button', { name: 'Adjust to group balance' }).click(); await save(page); await expect(card).toContainText('Still refundable₹0'); await expect(card.locator('tbody tr')).toHaveCount(5);
  await page.evaluate(() => openGroup(1)); const kv = dr(page).locator('.kv').first(); await expect(kv).toContainText('7 +1 cancelled'); await expect(kv).toContainText('₹1,75,000'); await expect(kv).toContainText('Refunded₹2,000');
  await page.evaluate(() => { closeOverlays(); go('dashboard'); }); await expect(page.locator('#hdList tr[data-grp]')).toHaveCount(1); await expect(page.locator('#hdList tbody tr')).toHaveCount(1); await expect(page.locator('#homeTrips')).toContainText('7 / 12');
  await page.evaluate(() => { reportTab = 'moves'; go('reports'); }); await expect(page.locator('#page-reports')).toContainText('Adjusted to group balance'); await page.evaluate(() => { reportTab = 'groups'; render(); }); await expect(page.locator('#page-reports')).toContainText('KMC-G-00001');
  expect(errors).toEqual([]);
});
test('from an enquiry: the quotation fills the numbers; seats running out asks first; one passenger becomes a group', async ({ page }) => {
  const { errors } = await open(page, { width: 1280, height: 900 });
  await page.evaluate(() => kmc('/quote/send', { lead_id: 5, dest: 'Kashmir', pax: 13, rate: 25000, message: 'Hi' })); await page.evaluate(() => openLead(5)); await dr(page).getByRole('button', { name: 'Group booking' }).click();
  await expect(F(page, 'adults')).toHaveValue('13'); await expect(F(page, 'rate')).toHaveValue('25000'); await expect(F(page, 'name')).toHaveValue('Meera Nair'); await F(page, 'departure_id').selectOption({ index: 1 });
  await save(page); await expect(page.locator('.modal [data-err]')).toContainText('12 seats and 12 left'); await F(page, 'adults').fill('12'); await save(page); await expect(dr(page)).toContainText('KMC-G-00001'); await page.evaluate(() => closeOverlays());
  await page.evaluate(async () => { const d = await kmc('/departures', { trip_id: 1, code: 'KTB-02', depart_date: addDays(todayStr(), 90) }), p = await kmc('/passengers', { departure_id: d.id, name: 'MGR', package_cost: 200000 }); await kmc('/payments', { passenger_id: p.id, instalment: 'advance', amount: 40000, paid_on: todayStr(), method: 'Cash', verify: true }); await loadKmc(); render(); openPassenger(p.id); });
  await dr(page).getByRole('button', { name: 'Make a group' }).click(); await F(page, 'adults').fill('8'); await F(page, 'rate').fill('25000'); await expect(page.locator('[data-live="rate"]')).toContainText('own cost changes from ₹2,00,000 to ₹25,000'); await expect(F(page, 'share')).toBeChecked(); await save(page);
  await expect(dr(page)).toContainText('KMC-G-00002'); await expect(dr(page).locator('.kv').first()).toContainText('₹1,60,000'); await expect(dr(page).locator('tr[data-pax]').nth(4)).toContainText('₹5,000'); expect(errors).toEqual([]);
});

test('adults, children and infants each with their own rate; a WhatsApp contact fills the form', async ({ page }) => {
  const { errors } = await open(page); await page.getByRole('button', { name: 'Group booking' }).click(); await F(page, 'departure_id').selectOption({ index: 1 });
  const m = page.locator('.modal'); await m.locator('[data-cq]').fill('0032'); await m.locator('.cpick-r button', { hasText: 'Meera Nair' }).click(); await expect(F(page, 'name')).toHaveValue('Meera Nair'); await expect(F(page, 'phone')).toHaveValue('919847000032');
  await expect(F(page, 'names_child')).toBeHidden(); await F(page, 'adults').fill('2'); await F(page, 'rate').fill('27500'); await F(page, 'children').fill('1'); await save(page); await expect(m.locator('[data-err]')).toContainText('rate for a child');
  await F(page, 'child_rate').fill('15000'); await F(page, 'infants').fill('1'); await expect(page.locator('[data-live="rate"]')).toContainText('2 adults × ₹27,500 + 1 child × ₹15,000 + 1 infant free = ₹70,000'); await F(page, 'names_child').fill('Minnu'); expect(await fits(page)).toBe(true);
  for (const k of ['adults', 'child_rate']) expect((await F(page, k).boundingBox()).height).toBeGreaterThanOrEqual(42); if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/group.png' }); await save(page);
  await expect(dr(page).locator('.kv').first()).toContainText('2 adults, 1 child, 1 infant'); await expect(dr(page).locator('tr[data-pax]', { hasText: 'Minnu' })).toContainText('Child'); await expect(dr(page).locator('tr[data-pax]', { hasText: 'Infant 1' })).toContainText('Paid'); if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/done.png' });
  await dr(page).getByRole('button', { name: 'Add passengers' }).click(); await F(page, 'adults').fill('0'); await F(page, 'children').fill('1'); await expect(page.locator('[data-live="rate"]')).toContainText('4 → 5 passengers · group total ₹70,000 → ₹85,000'); await save(page); await expect(dr(page).locator('tr[data-pax]')).toHaveCount(5);
  await dr(page).getByRole('button', { name: 'Add 3 names' }).click(); await F(page, 'names_infant').fill('Kunju'); await save(page); await expect(dr(page)).toContainText('Kunju'); await dr(page).locator('[data-act="grpEdit"]').click(); await F(page, 'child_rate').fill('10000'); await save(page); await expect(dr(page).locator('.kv').first()).toContainText('₹75,000');
  await page.evaluate(() => editPassenger(paxOf(1).id)); await expect(page.locator('.modal .cpick')).toHaveCount(0); await F(page, 'pax_type').selectOption('child'); await expect(F(page, 'package_cost')).toHaveValue('10000'); await page.evaluate(() => closeOverlays());
  await page.evaluate(() => openLead(5)); await expect(dr(page)).toContainText('KTB-01'); await page.evaluate(() => { closeOverlays(); go('trips'); }); await expect(page.locator('#page-trips')).toContainText('+1 infant'); expect(errors).toEqual([]);
});
test('Book in a chat: inside the KMC page the form opens over the Inbox; a new contact works before the list knows them', async ({ page }) => {
  const { errors } = await open(page); await page.evaluate(() => kmc('/quote/send', { lead_id: 5, dest: 'Kashmir', pax: 3, rate: 26000, message: 'Hi' }));
  const say = d => page.evaluate(d => window.postMessage({ source: 'lv-chats', type: 'book', ...d }, '*'), d); await page.evaluate(() => addEventListener('message', e => { if (e.origin !== location.origin) { if (e.data.type === 'book') bookFromChat(e.data); } }));
  await say({ leadId: 5 }); const m = page.locator('.modal'); await expect(m).toContainText('Book Meera Nair'); if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/who.png' }); await m.getByRole('button', { name: 'Group or family' }).click();
  await expect(F(page, 'name')).toHaveValue('Meera Nair'); await expect(F(page, 'adults')).toHaveValue('3'); await expect(F(page, 'rate')).toHaveValue('26000'); if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/filled.png' }); await page.evaluate(() => closeOverlays());
  await say({ leadId: 77, lead: { Id: 77, Name: '919847111222', Phone: '919847111222', Email: '' } }); await m.getByRole('button', { name: 'One traveller' }).click(); await expect(F(page, 'phone')).toHaveValue('919847111222'); await expect(F(page, 'name')).toHaveValue(''); expect(await fits(page)).toBe(true); if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/one.png' });
  await F(page, 'departure_id').selectOption({ index: 1 }); await F(page, 'name').fill('Ravi'); await F(page, 'package_cost').fill('27000'); page.once('dialog', d => d.dismiss()); await save(page); await expect(page.locator('.toast', { hasText: 'Booked' })).toBeVisible();
  expect(await page.evaluate(() => K.passengers[0].lead_id)).toBe(77); await say({ leadId: 77, lead: { Id: 77, Name: 'Ravi', Phone: '919847111222' } }); await expect(m).toContainText('Already booked'); expect(errors).toEqual([]);
});
