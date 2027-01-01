// 🎒 KMC bookings: adults / children / infants at their own rates, a WhatsApp contact instead of typing, and a booking
// straight from a chat in the Inbox. The real pages and Worker modules, on in-memory SQLite.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sqliteD1 } from '../../cloudflare-worker/umrah-test-env.js';
import { handleKmc } from '../../cloudflare-worker/kmc-trips.js';
const DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), SITE = 'http://kmc.test/', WORKER = 'https://leadvyne-api-proxy.leadvyne.workers.dev', OWNER = 'owner@kmc.example', PHONE = { width: 390, height: 844 }, PC = { width: 1280, height: 860 };
async function open(page, url, { size = PHONE, dash = 'kmc' } = {}) {
  const env = { DB: sqliteD1() }, c = { Id: 9, client_name: 'KMC', business_name: 'KMC', industry: 'travel', ta_enabled: 'Yes', authentik_email: OWNER, custom_dashboard: dash, team_permissions: '{}' }, errors = []; page.on('pageerror', e => errors.push(e.message));
  const at = new Date().toISOString(), leads = [{ Id: 2, Name: 'Asha Menon', Phone: '919800000002', LastCustomerMsgAt: at }, { Id: 3, Name: 'Jijesh Kumar', Phone: '971562319398', LastCustomerMsgAt: '2026-01-01T00:00:00Z' }, { Id: 4, Name: 'Insta', Phone: 'ig:55' }];
  const json = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'Content-Type': 'application/json' } }), deps = { requireSession: async () => ({ cid: '9', email: OWNER }), getClient: async () => c, json };
  const api = async (p, body) => (await handleKmc(new Request(WORKER + '/kmc' + p, { method: body ? 'POST' : 'GET', headers: { Authorization: 'Bearer x' }, body: body && JSON.stringify(body) }), env, deps)).json();
  const t = await api('/trips', { name: 'Kashmir' }); await api('/departures', { trip_id: t.id, code: 'KASH-APRIL', depart_date: '2027-04-01', capacity: 22 });
  const row = { lead_id: 2, client_id: 9, channel: 'whatsapp', name: 'Asha Menon', phone: '919800000002', conv_id: '502', inbox_id: '9', status: 'open', handover: 'No', assignee_email: '', priority: 0, labels: '', labels_key: ',', pinned: 0, unread_count: 0, last_read_at: at, last_message_id: 1, last_message_at: at, last_message_preview: 'Hi', last_message_dir: 'in', last_sender: 'customer', last_customer_at: at, synced: 1, updated_at: at };
  await page.addInitScript(me => { localStorage.setItem('lv_session', me); localStorage.setItem('lv_me_email', me); }, OWNER); await page.setViewportSize(size);
  await page.route('**/*', async route => {
    const req = route.request(), u = new URL(req.url()), p = u.pathname;
    if (u.href.startsWith(SITE)) return p === '/sw.js' ? route.abort() : route.fulfill({ path: path.join(DIR, p) });
    if (!u.href.startsWith(WORKER)) return route.abort();
    if (p.startsWith('/kmc/')) { const r = await handleKmc(new Request(u.href, { method: req.method(), headers: { Authorization: 'Bearer x' }, body: req.method() === 'GET' ? undefined : req.postData() }), env, deps); return route.fulfill({ status: r.status, contentType: 'application/json', body: await r.text() }); }
    if (p === '/session/me') return route.fulfill({ json: { client_id: '9', client: c, email: OWNER } });
    if (p.endsWith('/chats/v2/bootstrap')) return route.fulfill({ json: { version: 'v1', me: { email: OWNER, staff: false }, agents: [], labels: [], inboxes: [], canned: [], settings: {}, views: [], macros: [] } });
    if (p.endsWith('/chats/v2/counts')) return route.fulfill({ json: { all: 1, unread: 0, unread_by_channel: { whatsapp: 0, instagram: 0 } } });
    if (p.endsWith('/chats/v2/list')) return route.fulfill({ json: { rows: u.searchParams.get('updated_since') !== null ? [] : [row], cursor: null } });
    if (p.endsWith('/chats/v2/thread')) return route.fulfill({ json: { messages: [{ id: 1, role: 'user', content: 'Hi, 3 of us for Kashmir', ts: at }], has_more: false, conversation: row } });
    if (/\/records/.test(p)) return route.fulfill({ json: { list: req.method() === 'GET' && !/tables\/(tb|cs)\//.test(p) ? leads : [], pageInfo: { isLastPage: true } } });
    return route.fulfill({ json: { list: [], columns: [] } });
  });
  await page.goto(SITE + url, { waitUntil: 'domcontentloaded' }); return { errors, api };
}
const F = (page, k) => page.locator(`.modal [data-k="${k}"]`), save = page => page.locator('.modal [data-save]').click(), dr = page => page.locator('.drawer'), hint = page => page.locator('[data-live="rate"]');
// A form puts the cursor in its first box a moment after it opens; typing before that would land there.
const ready = page => page.waitForFunction(() => document.activeElement?.matches('.modal [data-k]'));
const fits = page => page.evaluate(() => [...document.querySelectorAll('.modal-b,.drawer-b')].every(d => d.scrollWidth <= d.clientWidth + 1)), shot = (page, n) => process.env.SHOTS && page.screenshot({ path: `${process.env.SHOTS}/${n}.png` });

test('a group on a phone: pick the WhatsApp contact, 2 adults, a child and an infant at their own rates', async ({ page }) => {
  const { errors, api } = await open(page, 'kmc.html?app=1#ledger'); await page.waitForFunction(() => leads.length); await page.getByRole('button', { name: 'Group booking' }).click(); await ready(page);
  await expect(F(page, 'child_rate')).toBeHidden(); await expect(F(page, 'names_child')).toBeHidden(); await page.getByLabel('WhatsApp contact', { exact: true }).click(); await expect(page.locator('[data-cp]')).toHaveCount(2); await expect(page.locator('[data-cp]').first()).toContainText('Asha'); await shot(page, '1-contacts');
  await page.getByLabel('WhatsApp contact', { exact: true }).fill('56231 9398'); await expect(page.locator('[data-cp]')).toHaveCount(1); await page.locator('[data-cp]').click(); await expect(F(page, 'name')).toHaveValue('Jijesh Kumar'); await expect(F(page, 'phone')).toHaveValue('971562319398');
  await F(page, 'departure_id').selectOption({ index: 1 }); await F(page, 'adults').fill('2'); await F(page, 'children').fill('1'); await F(page, 'infants').fill('1'); await F(page, 'rate').fill('27500'); await F(page, 'child_rate').fill('15000');
  await save(page); await expect(page.locator('.modal [data-err]')).toContainText('rate per infant'); await F(page, 'infant_rate').fill('0'); await expect(hint(page)).toContainText('2 adults × ₹27,500 + 1 child × ₹15,000 + 1 infant × ₹0 = ₹70,000'); await F(page, 'names_child').fill('Kunju'); expect(await fits(page)).toBe(true);
  await F(page, 'adults').scrollIntoViewIfNeeded(); await shot(page, '2-form'); await save(page);
  await expect(dr(page)).toContainText('KMC-G-00001'); await expect(dr(page).locator('.kv').first()).toContainText('2 adults, 1 child, 1 infant'); await expect(dr(page).locator('tr[data-pax]', { hasText: 'Kunju' })).toContainText('Child'); expect(await fits(page)).toBe(true); await shot(page, '3-group');
  expect((await api('/data')).passengers.map(p => [p.pax_type, p.package_cost, p.lead_id])).toEqual([['adult', 27500, 3], ['adult', 27500, null], ['child', 15000, null], ['infant', 0, null]]);
  await dr(page).getByRole('button', { name: 'Add passengers' }).click(); await ready(page); await F(page, 'adults').fill('0'); await F(page, 'children').fill('1'); await expect(F(page, 'child_rate')).toHaveValue('15000'); await expect(hint(page)).toContainText('4 → 5 passengers · group total ₹70,000 → ₹85,000'); await save(page); await expect(dr(page).locator('tr[data-pax]')).toHaveCount(5);
  await dr(page).getByRole('button', { name: /Add \d names/ }).click(); await ready(page); await F(page, 'names_infant').fill('Vava'); await save(page); await expect(dr(page).locator('tr[data-pax]', { hasText: 'Vava' })).toContainText('Infant');
  await dr(page).getByRole('button', { name: 'Edit', exact: false }).first().click(); await ready(page); await F(page, 'child_rate').fill('12000'); await save(page); await expect(dr(page).locator('.kv').first()).toContainText('₹79,000'); expect(errors).toEqual([]);
});
test('in the Inbox on a computer: Book opens the form over the chat with the name and number filled in', async ({ page }) => {
  const { errors, api } = await open(page, 'kmc.html#inbox', { size: PC }); await page.waitForFunction(() => leads.length); const f = page.frameLocator('#frames iframe.on');
  await f.getByText('Asha Menon').first().click(); await f.locator('#kmcBookBtn').click(); await ready(page); await expect(page.locator('.modal h3')).toContainText('New booking'); await expect(F(page, 'name')).toHaveValue('Asha Menon'); await expect(F(page, 'phone')).toHaveValue('919800000002'); await expect(page.locator('.cpon')).toContainText('Asha Menon'); await expect(F(page, 'names')).toBeHidden(); await shot(page, '4-inbox');
  await F(page, 'departure_id').selectOption({ index: 1 }); await F(page, 'rate').fill('27500'); await save(page); await expect(dr(page)).toContainText('KMC-B-00001'); let d = await api('/data'); expect([d.passengers.length, d.groups.length, d.passengers[0].lead_id]).toEqual([1, 0, 2]);
  await page.evaluate(() => closeOverlays()); await expect(f.locator('#kmcBookBtn')).toBeVisible(); await f.locator('#kmcBookBtn').click(); await ready(page); await expect(page.locator('.cpon')).toContainText('Already booked: KMC-B-00001'); await F(page, 'departure_id').selectOption({ index: 1 }); await F(page, 'rate').fill('20000'); await F(page, 'children').fill('2'); await F(page, 'child_rate').fill('9000'); await save(page);
  await expect(dr(page)).toContainText('KMC-G-00001'); d = await api('/data'); expect([d.passengers.length, d.groups[0].money.package_total, d.groups[0].money.children]).toEqual([4, 38000, 2]); expect(errors).toEqual([]);
});
test('from the phone app’s chat: KMC opens with the booking ready, and Back goes to Chats', async ({ page }) => {
  const { errors } = await open(page, 'chats.html?client=9&token=t&skin=m'); await page.getByText('Asha Menon').first().click(); const b = page.locator('#kmcBookBtn'); await expect(b).toBeVisible();
  const box = await b.boundingBox(); expect(box.x).toBeGreaterThanOrEqual(0); expect(box.x + box.width).toBeLessThanOrEqual(390); const name = await page.locator('.chat-name').boundingBox(); expect(name.width).toBeGreaterThan(70); await shot(page, '5-phone-chat');
  await b.click(); await expect(page).toHaveURL(/kmc\.html\?app=1/); await expect(F(page, 'name')).toHaveValue('Asha Menon'); await expect(F(page, 'phone')).toHaveValue('919800000002'); await expect(page.locator('#brand .app-back')).toHaveAttribute('href', 'm.html#chats'); expect(await fits(page)).toBe(true); await shot(page, '6-phone-book'); expect(errors).toEqual([]);
});
test('a new passenger from a contact, as a child; the type can be changed', async ({ page }) => {
  const { errors, api } = await open(page, 'kmc.html?app=1#ledger'); await page.waitForFunction(() => leads.length); page.on('dialog', d => d.dismiss()); await page.locator('#page-ledger [data-act="newPax"]').click(); await ready(page);
  await page.getByLabel('WhatsApp contact', { exact: true }).fill('asha'); await page.locator('[data-cp]').click(); await F(page, 'departure_id').selectOption({ index: 1 }); await F(page, 'pax_type').selectOption('child'); await F(page, 'package_cost').fill('9000'); await save(page); const r = page.locator('#page-ledger tr[data-pax]'); await expect(r).toContainText('Child');
  await r.getByRole('button', { name: 'Edit Asha Menon' }).click(); await ready(page); await expect(page.locator('.cpick')).toHaveCount(0); await expect(F(page, 'pax_type')).toHaveValue('child'); await F(page, 'pax_type').selectOption('infant'); await save(page); await expect(r).toContainText('Infant'); const p = (await api('/data')).passengers[0]; expect([p.lead_id, p.pax_type]).toEqual([2, 'infant']); expect(errors).toEqual([]);
});
test('another account’s Inbox has no Book button', async ({ page }) => {
  const { errors } = await open(page, 'chats.html?client=9&token=t', { size: PC, dash: '' }); await page.getByText('Asha Menon').first().click(); await expect(page.locator('#menuBtn')).toBeVisible(); await expect(page.locator('#kmcBookBtn')).toHaveCount(0); expect(errors).toEqual([]);
});
