// 🛏️ KMC: Double, Triple or Quad sharing, from the payment form to the printed receipt. Real Worker, in-memory SQLite.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sqliteD1 } from '../../cloudflare-worker/umrah-test-env.js';
import { handleKmc } from '../../cloudflare-worker/kmc-trips.js';
const file = p => 'file://' + path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', p), WORKER = 'https://leadvyne-api-proxy.leadvyne.workers.dev', OWNER = 'owner@kmc.example';
async function open(page, size = { width: 390, height: 844 }) {
  const env = { DB: sqliteD1() }, c = { Id: 9, client_name: 'KMC', industry: 'travel', authentik_email: OWNER, custom_dashboard: 'kmc', team_permissions: '{}' }, errors = [], leads = [{ Id: 5, Name: 'Chitra', Phone: '919847000005', Stage: 'new' }]; page.on('pageerror', e => errors.push(e.message));
  const crm = { getLead: async (e, c, id) => leads.find(l => l.Id === Number(id)) || null, leadByPhone: async () => null, sendDocument: async () => ({ ok: true, via: 'chat' }) };
  const deps = { crm, requireSession: async () => ({ cid: '9', email: OWNER }), getClient: async () => c, json: (d, s = 200) => new Response(JSON.stringify(d), { status: s }) };
  const api = async (p, body) => (await handleKmc(new Request(WORKER + '/kmc' + p, { method: 'POST', body: JSON.stringify(body) }), env, deps)).json();
  const t = await api('/trips', { name: 'Kashmir' }), dep = (await api('/departures', { trip_id: t.id, code: 'KASH-APRIL', depart_date: '2027-04-01', capacity: 22 })).id;
  for (const x of [{ name: 'Anu', room: 'double' }, { name: 'Biju' }, { name: 'Chitra', lead_id: 5 }]) await api('/passengers', { departure_id: dep, package_cost: 20000, ...x });
  await api('/groups', { departure_id: dep, name: 'Dev', pax: 3, rate: 9000 });
  await api('/quote/send', { lead_id: 5, dest: 'Kashmir', pax: 1, rate: 20000, cur: 'INR', room: 'quad', message: 'Hi' });
  await page.addInitScript(me => { localStorage.setItem('lv_session', me); localStorage.setItem('lv_me_email', me); window.print = () => {}; }, OWNER); await page.setViewportSize(size);
  await page.route('**/*', async route => {
    const req = route.request(), u = new URL(req.url()); if (u.protocol === 'file:') return route.continue(); if (!u.href.startsWith(WORKER)) return route.abort();
    if (u.pathname.startsWith('/kmc/')) { const r = await handleKmc(new Request(u.href, { method: req.method(), body: req.method() === 'GET' ? undefined : req.postData() }), env, deps); return route.fulfill({ status: r.status, contentType: 'application/json', body: await r.text() }); }
    if (u.pathname === '/session/me') return route.fulfill({ json: { client_id: '9', client: c, email: OWNER } });
    return route.fulfill({ json: { list: [], columns: [], pageInfo: { isLastPage: true } } });
  });
  await page.goto(file('kmc.html') + (size.width < 700 ? '?app=1' : '') + '#ledger'); await expect(page.locator('#app')).toBeVisible(); await page.waitForFunction(() => K.passengers.length === 6);
  return { errors };
}
const F = (page, k) => page.locator(`.modal [data-k="${k}"]`), id = (page, n) => page.evaluate(n => K.passengers.find(p => p.name === n).id, n), shot = (page, n) => process.env.SHOTS && page.screenshot({ path: `${process.env.SHOTS}/${n}.png` });
const printed = async page => { await page.evaluate(() => printReceipt(Math.max(...K.payments.map(x => x.id)))); return page.locator('#printArea tr', { hasText: 'Room sharing' }); };

test('record payment: the booking’s room is there, a choice is saved and printed on the receipt', async ({ page }) => {
  const { errors } = await open(page); await page.evaluate(i => recordPayment(i), await id(page, 'Anu')); const room = F(page, 'room'); await expect(room).toHaveValue('double');
  await expect(room.locator('option')).toHaveText(['— Not chosen —', 'Double Sharing', 'Triple Sharing', 'Quad Sharing (4 persons)']);
  await F(page, 'passenger_id').selectOption({ label: await F(page, 'passenger_id').locator('option', { hasText: 'Biju' }).textContent() }); await expect(room).toHaveValue('');
  await room.selectOption('triple'); await F(page, 'amount').fill('5000'); await F(page, 'method').selectOption('Cash'); await F(page, 'verify').check(); await room.scrollIntoViewIfNeeded(); await shot(page, 'room-pay');
  expect(await page.locator('.modal-b').evaluate(e => e.scrollWidth <= e.clientWidth + 1)).toBe(true); await page.locator('.modal [data-save]').click(); await expect.poll(() => page.evaluate(() => K.payments.length)).toBe(1);
  await expect(await printed(page)).toContainText('Triple Sharing'); await page.emulateMedia({ media: 'print' }); await shot(page, 'room-receipt'); await page.emulateMedia({ media: 'screen' });
  await expect(page.locator('tr[data-pax]', { hasText: 'Biju' }).first()).toContainText('Triple Sharing'); expect(errors).toEqual([]);
});
test('from the last quotation; for a group; for several together; on the booking', async ({ page }) => {
  const { errors } = await open(page, { width: 1280, height: 900 }); await page.evaluate(i => recordPayment(i), await id(page, 'Chitra')); await expect(F(page, 'room')).toHaveValue('quad');
  const pick = F(page, 'passenger_id'); await pick.selectOption({ index: 1 }); await expect(F(page, 'room')).toHaveValue(''); await F(page, 'room').selectOption('double'); await F(page, 'amount').fill('3000'); await F(page, 'method').selectOption('Cash'); await F(page, 'verify').check(); await page.locator('.modal [data-save]').click();
  await expect.poll(() => page.evaluate(() => K.passengers.filter(p => p.group_id).map(p => p.room).join())).toBe('double,double,double'); await expect(await printed(page)).toContainText('Double Sharing');
  await expect(page.locator('.modal')).toBeVisible();   // the receipt, offered for WhatsApp
  await page.evaluate(() => { closeOverlays(); document.querySelectorAll('.modal-bg').forEach(x => x.remove()); });
  const [a, b] = [await id(page, 'Anu'), await id(page, 'Biju')]; await page.evaluate(x => payMany(x), [a, b]); await expect(F(page, 'room')).toHaveValue(''); await expect(F(page, 'room').locator('option').first()).toContainText('keep as it is');
  await F(page, 'total').fill('2000'); await F(page, 'method').selectOption('Cash'); await page.locator('.modal [data-save]').click(); await expect.poll(() => page.evaluate(() => K.payments.length)).toBe(3); expect(await page.evaluate(() => K.passengers.slice(0, 2).map(p => p.room))).toEqual(['double', '']);
  await page.evaluate(() => document.querySelectorAll('.modal-bg').forEach(x => x.remove())); await page.evaluate(i => editPassenger(i), b); await F(page, 'room').selectOption('quad'); await shot(page, 'room-booking'); await page.locator('.modal [data-save]').click();
  await expect(page.locator('tr[data-pax]', { hasText: 'Biju' }).first()).toContainText('Quad Sharing (4 persons)'); expect(errors).toEqual([]);
});
