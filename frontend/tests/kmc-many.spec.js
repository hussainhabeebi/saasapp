// ☑️ KMC: ticking several passengers and handling them together: one payment shared out with a receipt for each, one
// change for all, a group from passengers booked one by one. The real Worker modules answer on in-memory SQLite.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sqliteD1 } from '../../cloudflare-worker/umrah-test-env.js';
import { handleKmc } from '../../cloudflare-worker/kmc-trips.js';
const file = p => 'file://' + path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', p), WORKER = 'https://leadvyne-api-proxy.leadvyne.workers.dev', OWNER = 'owner@kmc.example', COORD = 'coord@kmc.example';
async function open(page, { size = { width: 390, height: 844 }, me = OWNER, hash = 'trips' } = {}) {
  const env = { DB: sqliteD1() }, c = { Id: 9, client_name: 'KMC', industry: 'travel', ta_enabled: 'Yes', authentik_email: OWNER, team_emails: COORD, custom_dashboard: 'kmc', team_permissions: '{}' }, errors = []; page.on('pageerror', e => errors.push(e.message));
  const deps = { requireSession: async r => ({ cid: '9', email: r.headers.get('Authorization').slice(7) }), getClient: async () => c, json: (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'Content-Type': 'application/json' } }) };
  const api = async (p, body, who = OWNER) => (await handleKmc(new Request(WORKER + '/kmc' + p, { method: 'POST', headers: { Authorization: 'Bearer ' + who }, body: JSON.stringify(body) }), env, deps)).json();
  const t = await api('/trips', { name: 'Kashmir' }), dep = (await api('/departures', { trip_id: t.id, code: 'KASH-APRIL', depart_date: '2027-04-01', capacity: 22, coordinator: COORD })).id; await api('/departures', { trip_id: t.id, code: 'KASH-MAY', depart_date: '2027-05-01', capacity: 22 });
  for (const [name, cost] of [['Dhanalakshmi T', 50000], ['Biju Kumar', 50000], ['Chitra Menon', 40000], ['Deepa Raj', 50000]]) await api('/passengers', { departure_id: dep, name, phone: '9847000001', plan: 'Standard', package_cost: cost });
  await page.addInitScript(me => { localStorage.setItem('lv_session', me); localStorage.setItem('lv_me_email', me); window.print = () => {}; }, me); await page.setViewportSize(size);
  await page.route('**/*', async route => {
    const req = route.request(), u = new URL(req.url()), p = u.pathname; if (u.protocol === 'file:') return route.continue(); if (!u.href.startsWith(WORKER)) return route.abort();
    if (p.startsWith('/kmc/')) { const r = await handleKmc(new Request(u.href, { method: req.method(), headers: { Authorization: 'Bearer ' + me }, body: req.method() === 'GET' ? undefined : req.postData() }), env, deps); return route.fulfill({ status: r.status, contentType: 'application/json', body: await r.text() }); }
    if (p === '/session/me') return route.fulfill({ json: { client_id: '9', client: c, email: me } });
    return route.fulfill({ json: { list: [], columns: [], pageInfo: { isLastPage: true } } });
  });
  await page.goto(file('kmc.html') + '?app=1#' + hash); await expect(page.locator('#app')).toBeVisible(); await page.waitForFunction(() => K.passengers.length === 4);
  return { errors, dep };
}
const F = (page, k) => page.locator(`.modal [data-k="${k}"]`), save = page => page.locator('.modal [data-save]').click(), dr = page => page.locator('.drawer'), tick = (page, name) => page.getByRole('checkbox', { name: 'Select ' + name });
const fits = page => page.evaluate(() => [...document.querySelectorAll('.modal-b,.drawer-b')].every(d => d.scrollWidth <= d.clientWidth + 1)), shot = (page, n) => process.env.SHOTS && page.screenshot({ path: `${process.env.SHOTS}/${n}.png` });
const row = (page, name) => dr(page).locator('tr[data-pax]', { hasText: name });

test('on a phone: tick two on the batch, share one payment, each gets a record and a balance', async ({ page }) => {
  const { errors, dep } = await open(page); await page.evaluate(d => openDeparture(d), dep); const bar = dr(page).locator('.selbar'); await expect(bar).toBeHidden();
  await tick(page, 'Dhanalakshmi T').check(); await expect(bar).toContainText('Tick one more'); await expect(bar.getByRole('button', { name: 'One payment' })).toBeDisabled(); await expect(dr(page).locator('h2')).toContainText('KASH-APRIL');
  await tick(page, 'Chitra Menon').check(); await expect(bar).toContainText('2 selected · balance ₹90,000'); expect(await fits(page)).toBe(true); await shot(page, '1-ticked');
  await bar.getByRole('button', { name: 'One payment' }).click(); await F(page, 'total').fill('6000'); const left = page.locator('[data-left]'); await expect(page.locator('[data-amt]').nth(0)).toHaveValue('3000'); await expect(left).toContainText('✓ ₹6,000 shared between 2');
  await page.locator('[data-joinpax]').selectOption({ index: 1 }); await expect(page.locator('[data-amt]').nth(2)).toHaveValue('2000'); await expect(page.locator('[data-after="0"]')).toContainText('₹50,000 → ₹48,000');
  await page.locator('[data-amt]').nth(0).fill('3000'); await expect(left).toContainText('₹1,000 more than was received'); await F(page, 'reference').fill('UTR991'); await F(page, 'paid_by').fill('Dhanalakshmi T'); await save(page); await expect(page.locator('.modal [data-err]')).toContainText('must be the same');
  await page.locator('[data-amt]').nth(1).fill('1000'); await expect(left).toContainText('✓'); await F(page, 'verify').check(); expect(await fits(page)).toBe(true); await page.locator('.modal-b').evaluate(e => e.scrollTop = 0); await shot(page, '2-share'); await save(page);
  const done = page.locator('.modal'); await expect(done).toHaveCount(1); await expect(done).toContainText('KMC-J-00001 · ₹6,000'); await expect(done.locator('tbody tr')).toHaveCount(3); await expect(done.getByTitle('Send the receipt on WhatsApp')).toHaveCount(3); expect(await fits(page)).toBe(true); await shot(page, '3-saved');
  await done.locator('[data-close]').first().click(); await expect(row(page, 'Dhanalakshmi')).toContainText('₹47,000'); await expect(row(page, 'Chitra')).toContainText('₹39,000'); await expect(row(page, 'Deepa')).toContainText('₹50,000'); await expect(dr(page).locator('.selbar')).toBeHidden();
  await row(page, 'Biju').click(); await expect(dr(page)).toContainText('KMC-J-00001 by Dhanalakshmi T'); await expect(dr(page)).toContainText('Part Paid'); expect(errors).toEqual([]);
});
test('ledger on a computer: ticks survive a search; edit together; make a group; verify a joint payment at once', async ({ page }) => {
  const { errors } = await open(page, { size: { width: 1280, height: 900 }, hash: 'ledger' }); const L = page.locator('#page-ledger'), q = L.locator('[data-f="q"]'), bar = L.locator('.selbar');
  await q.fill('Biju'); await expect(L.locator('tr[data-pax]')).toHaveCount(1); await q.fill(''); await expect(L.locator('tr[data-pax]')).toHaveCount(4);
  await tick(page, 'Biju Kumar').check(); await q.fill('9847'); await expect(L.locator('tr[data-pax]')).toHaveCount(4); await expect(tick(page, 'Biju Kumar')).toBeChecked(); await tick(page, 'Deepa Raj').check(); await expect(bar).toContainText('Biju Kumar, Deepa Raj'); await shot(page, '4-ledger');
  await bar.getByRole('button', { name: 'Edit together' }).click(); await F(page, 'departure_id').selectOption({ index: 2 }); await F(page, 'package_cost').fill('45000'); await save(page); await expect(page.locator('.toast', { hasText: '2 passengers changed' })).toBeVisible();
  await expect(L.locator('tr[data-pax]', { hasText: 'Deepa' })).toContainText('KASH-MAY'); await expect(L.locator('tr[data-pax]', { hasText: 'Deepa' })).toContainText('₹45,000'); await expect(bar).toBeHidden();
  await L.locator('[data-tickall]').check(); await expect(bar).toContainText('4 selected'); await bar.getByRole('button', { name: 'Make a group' }).click(); await expect(page.locator('.toast', { hasText: 'same batch' })).toBeVisible(); await bar.getByRole('button', { name: 'Clear' }).click();
  await tick(page, 'Biju Kumar').check(); await tick(page, 'Deepa Raj').check(); await bar.getByRole('button', { name: 'Make a group' }).click(); await save(page); await expect(dr(page)).toContainText('KMC-G-00001'); await expect(dr(page).locator('.kv').first()).toContainText('₹90,000'); await page.evaluate(() => closeOverlays());
  await L.getByRole('button', { name: 'Record payment' }).first().click(); await page.getByRole('button', { name: 'One payment for several passengers' }).click(); await page.locator('[data-joinpax]').selectOption({ index: 1 }); await F(page, 'total').fill('1001'); await F(page, 'method').selectOption('Cash'); await save(page);
  await expect(page.locator('.modal')).toContainText('KMC-J-00001'); page.on('dialog', d => d.accept()); await page.locator('.modal [data-act=verify]').first().click(); await expect(page.locator('.toast', { hasText: '2 receipts' })).toBeVisible(); await expect(page.locator('.modal [data-act=verify]')).toHaveCount(0); await expect(page.locator('.modal [data-act=receipt]')).toHaveCount(2); expect(errors).toEqual([]);
});
test('a coordinator sees the passengers but nothing to tick', async ({ page }) => {
  const { errors, dep } = await open(page, { me: COORD }); await page.evaluate(d => openDeparture(d), dep); await expect(row(page, 'Biju')).toBeVisible(); await expect(page.locator('[data-tick]')).toHaveCount(0); expect(errors).toEqual([]);
});
test('ledger on a phone: the bar stays above the bottom menu', async ({ page }) => {
  const { errors } = await open(page, { hash: 'ledger' }); await tick(page, 'Dhanalakshmi T').check(); await tick(page, 'Biju Kumar').check(); const bar = page.locator('#page-ledger .selbar'); await expect(bar).toBeVisible();
  const [a, n] = [await bar.boundingBox(), await page.locator('#bottomNav').boundingBox()]; expect(a.y + a.height).toBeLessThanOrEqual(n.y); expect(a.y).toBeGreaterThan(300); await shot(page, '5-ledger-phone'); expect(errors).toEqual([]);
});
