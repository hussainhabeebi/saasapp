// 🧭 Departure desk (Travel Packages Pro → 💺 Departures → 🧭 Manage) and quotations in 🎫 Trips
// (✅ Convert to booking, 🗑 Delete quotation). /packages-pro/* is answered by the real worker handler
// (cloudflare-worker/packages-pro-routes.js + tpp-desk.js) on in-memory SQLite.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handlePackagesPro } from '../../cloudflare-worker/packages-pro-routes.js';
import { tppSettingsPatch } from '../../cloudflare-worker/packages-pro.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WORKER = 'https://leadvyne-api-proxy.leadvyne.workers.dev';
const TA = tab => 'file://' + path.resolve(__dirname, '../travel-agency.html') + `?client=7&token=boss@x.com&tab=${tab}`;
const ids = { packages: 'tp', bookings: 'tb', cases: 'tc', itineraries: 'ti', umrah_groups: 'tu' };
const PKGS = [{ Id: 12, name: 'Bali Escape', destination: 'Bali', nights: 5, sell_price: 55000, region: 'international', currency: 'INR' }];
const future = n => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);

function d1() {
  const db = new DatabaseSync(':memory:');
  const norm = a => a.map(v => v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v);
  const exec = (sql, args, mode) => {
    const st = db.prepare(sql);
    if (mode === 'first') { const r = st.get(...norm(args)); return r ? { ...r } : null; }
    if (mode === 'all') return { results: st.all(...norm(args)).map(r => ({ ...r })) };
    const r = st.run(...norm(args)); return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
  };
  const stmt = (sql, args = []) => ({ sql, args, bind: (...a) => stmt(sql, a), first: async () => exec(sql, args, 'first'), all: async () => exec(sql, args, 'all'), run: async () => exec(sql, args, 'run') });
  return { prepare: sql => stmt(sql), batch: async list => { db.exec('BEGIN'); try { const o = list.map(s => exec(s.sql, s.args, 'run')); db.exec('COMMIT'); return o; } catch (e) { db.exec('ROLLBACK'); throw e; } } };
}

async function backend(page, { trips = [], links = false } = {}) {
  const client = { Id: 7, client_name: 'Sky Travels', ta_enabled: 'Yes', ta_table_ids: JSON.stringify(ids), authentik_email: 'boss@x.com', team_emails: 'boss@x.com,sales@x.com' };
  Object.assign(client, tppSettingsPatch({ enabled: true }, client).fields);
  const env = { DB: d1() };
  const calls = { tb: [] };
  const deps = {
    requireSession: async req => { const t = (req.headers.get('Authorization') || '').slice(7); return t ? { cid: '7', email: t } : null; },
    getClientById: async () => client, ensureClientColumns: async () => {}, patchClientFields: async (e, id, f) => Object.assign(client, f),
    readTa: async (e, c, cid, kind) => ({ packages: PKGS }[kind] || []),
    waSend: async (e, c, cid, body) => { (client._wa ||= []).push(body); return 'wamid.1'; },
    json: (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'Content-Type': 'application/json' } }),
  };
  if (links) deps.links = {
    findLead: async () => null,
    createLead: async () => 501,
    patchLead: async () => {},
    tripWrite: async (_e, _c, _cid, method, body) => method === 'POST' ? { Id: 77 } : { Id: body.Id },
    ppEnsure: async e => { await e.DB.prepare(`CREATE TABLE IF NOT EXISTS pp_profiles (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, name TEXT NOT NULL DEFAULT '', phone_key TEXT NOT NULL DEFAULT '', lead_id INTEGER, date_of_birth TEXT NOT NULL DEFAULT '', anniversary TEXT NOT NULL DEFAULT '', family_group TEXT NOT NULL DEFAULT '', data_json TEXT NOT NULL DEFAULT '{}', created_by TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_by TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL)`).run(); },
  };
  const api = async (method, p, body) => {
    const res = await handlePackagesPro(new Request(WORKER + p, { method, headers: { Authorization: 'Bearer boss@x.com', 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }), env, deps);
    return res.json();
  };
  await page.route('**/*', async route => {
    const req = route.request(), url = req.url();
    if (url.startsWith('file://')) return route.continue();
    if (!url.startsWith(WORKER)) return route.abort();
    const u = new URL(url);
    if (u.pathname.startsWith('/packages-pro/')) {
      const res = await handlePackagesPro(new Request(url, { method: req.method(), headers: req.headers(), body: ['GET', 'HEAD'].includes(req.method()) ? undefined : req.postDataBuffer() }), env, deps);
      return route.fulfill({ status: res.status, headers: Object.fromEntries(res.headers), body: Buffer.from(await res.arrayBuffer()) });
    }
    if (u.pathname.startsWith('/umrah-ops/')) return route.fulfill({ json: { available: true, enabled: false, can_activate: true } });
    if (u.pathname.endsWith('/records/7')) return route.fulfill({ json: client });
    if (u.pathname.includes('/meta/')) return route.fulfill({ json: req.method() === 'GET' ? { columns: [] } : {} });
    if (u.pathname.includes('/tables/tb/records')) {
      if (req.method() !== 'GET') { const b = JSON.parse(req.postData() || '{}'); calls.tb.push({ method: req.method(), body: b }); return route.fulfill({ json: Array.isArray(b) ? b : { Id: 900, ...b } }); }
      return route.fulfill({ json: { list: trips, pageInfo: { isLastPage: true } } });
    }
    if (u.pathname.includes('/tables/tp/records')) return route.fulfill({ json: { list: PKGS } });
    return route.fulfill({ json: { list: [] } });
  });
  return { client, api, calls };
}

test('departure desk: Trip ID, own price, booking with passengers + advance, payments, passengers, invoice, Excel', async ({ page }) => {
  const { client } = await backend(page);
  await page.goto(TA('pkgpro'), { waitUntil: 'domcontentloaded' });
  await page.click('text=💺 Departures & Bookings');
  await page.click('text=+ New departure');
  await page.selectOption('#tppD_package_id', '12');
  await page.fill('#tppD_depart_date', future(40));
  await page.fill('#tppD_seats_total', '6');
  await page.fill('#tppD_price_adult', '40000');
  await page.fill('#tppD_boarding_point', 'Kochi');
  await page.click('text=Add departure');
  await expect(page.locator('#tppBody')).toContainText('TRIP-0001');
  await expect(page.locator('#tppBody tr:has-text("TRIP-0001")')).toContainText('40,000');

  // Book: one named passenger more than the head-count → the adults follow the list; advance 20k.
  await page.click('button:has-text("+ Book")');
  await page.fill('#tppB_name', 'Asha');
  await page.fill('#tppB_phone', '+919876543210');
  await page.fill('#tppB_adults', '1');
  await page.uncheck('#tppB_inst');
  await page.uncheck('#tppB_copy');
  await page.click('button:has-text("+ Passenger")');
  await page.fill('#tdkB1_name', 'Asha'); await page.fill('#tdkB1_age', '34'); await page.selectOption('#tdkB1_gender', 'female');
  await page.click('button:has-text("+ Passenger")');
  await page.fill('#tdkB2_name', 'Ravi'); await page.fill('#tdkB2_age', '36'); await page.fill('#tdkB2_room_sharing', 'twin');
  await page.fill('#tppB_advance', '20000');
  await page.selectOption('#tppB_advance_method', 'UPI');
  await page.check('#tppB_consent');
  await page.click('#tppBkBtn');
  await expect(page.locator('#tppBkMsg')).toContainText('PK-00001 confirmed');
  await expect(page.locator('#tppBkMsg')).toContainText('advance RC-00001');
  expect(client._wa.some(m => /Payment received — RC-00001/.test(m.text?.body || ''))).toBe(true);

  // 🧭 Manage: the departure on its own.
  await page.click('button:has-text("🧭 Manage")');
  const panel = page.locator('#tppBkPanel');
  await expect(panel).toContainText('TRIP-0001');
  await expect(panel).toContainText('Package value');
  await expect(panel).toContainText('INR 80,000');   // 2 adults × 40,000
  await expect(panel).toContainText('INR 60,000');   // pending
  await expect(panel).toContainText('2 named');

  // + Payment → ledger + receipt.
  await page.click('#tppBkPanel button:has-text("+ Payment")');
  await page.fill('#tdkPay_amount', '30000');
  await page.selectOption('#tdkPay_method', 'Bank transfer');
  await page.click('#tdkPayBtn');
  await expect(panel).toContainText('RC-00002 saved (instalment)');
  await expect(panel).toContainText('INR 30,000');   // balance now
  await expect(panel.locator('tr:has-text("RC-00001"):not(:has(tr))')).toContainText('Advance');

  // Passengers: add a third (takes a seat), edit, remove (frees it).
  await page.click('#tppBkPanel button:has-text("👥 Passengers")');
  await page.click('button:has-text("+ Add passenger")');
  await page.fill('#tdkP_name', 'Meera'); await page.fill('#tdkP_age', '8');
  await page.click('button:has-text("Add passenger"):not(:has-text("+"))');
  await expect(panel).toContainText('Meera');
  await expect(panel).toContainText('3 named');
  await panel.locator('tr:has-text("Meera"):not(:has(tr)) button:has-text("Edit")').click();
  await page.fill('#tdkP_boarding_point', 'Calicut');
  await page.click('button:has-text("Save passenger")');
  await expect(panel.locator('tr:has-text("Meera"):not(:has(tr))')).toContainText('Calicut');
  // Two questions: remove the passenger? give the seat back? — yes to both.
  const accept = d => d.accept();
  page.on('dialog', accept);
  await panel.locator('tr:has-text("Meera"):not(:has(tr)) button:has-text("Remove")').click();
  await expect(panel).not.toContainText('Meera');
  await expect(panel).toContainText('2 named');
  page.off('dialog', accept);

  // Excel: passenger list.
  const dl = page.waitForEvent('download');
  await page.click('button:has-text("Passenger list (Excel)")');
  const file = await (await dl).path();
  const bytes = readFileSync(file);
  expect(bytes.subarray(0, 2).toString()).toBe('PK');
  expect(bytes.toString('latin1')).toContain('Ravi');
  const dl2 = page.waitForEvent('download');
  await page.click('button:has-text("Payment report (Excel)")');
  expect(readFileSync(await (await dl2).path()).toString('latin1')).toContain('Payment history');

  // Invoice.
  await page.click('#tppBkPanel button:has-text("Invoice")');
  await expect(panel).toContainText('INV-00001');
  await page.click('button:has-text("Send on WhatsApp")');
  await expect(panel).toContainText('Sent on WhatsApp');
  expect(client._wa.some(m => /Invoice INV-00001/.test(m.text?.body || ''))).toBe(true);
});

test('quotations in 🎫 Trips: convert an accepted quote to a departure booking; delete a quote', async ({ page }) => {
  const trip = { Id: 55, client_name: 'Omar', client_phone: '971501112222', package_name: 'Bali Escape', departure_date: future(40), pax: 2, adults: 2, currency: 'INR', sell_price: 100000, deposit: 0, status: 'quoted', lead_id: 3 };
  const other = { Id: 56, client_name: 'Lina', client_phone: '971500000000', package_name: 'Dubai', pax: 1, currency: 'AED', sell_price: 3000, status: 'quoted' };
  const booked = { Id: 57, client_name: 'Paid Pat', package_name: 'Dubai', pax: 1, currency: 'AED', sell_price: 3000, deposit: 500, status: 'confirmed' };
  const { api, calls } = await backend(page, { trips: [trip, other, booked] });
  await api('POST', '/packages-pro/allotments', { package_id: '12', package_name: 'Bali Escape', depart_date: future(40), seats_total: 10 });
  await page.goto(TA('bookings'), { waitUntil: 'domcontentloaded' });
  await expect(page.locator('.booking-row[data-id="55"]')).toBeVisible();
  // A confirmed, paid trip can't be deleted.
  await expect(page.locator('.booking-row[data-id="57"] button[title="Delete quotation"]')).toHaveCount(0);

  await page.click('.booking-row[data-id="55"]');
  await expect(page.locator('#bookingConvertBtn')).toBeVisible();
  await expect(page.locator('#bookingDeleteBtn')).toBeVisible();
  await page.click('#bookingConvertBtn');
  await expect(page.locator('#taConvDep')).toContainText('TRIP-0001');
  await page.click('button:has-text("Book on this departure")');
  await expect(page.locator('#tppB_name')).toHaveValue('Omar');
  await expect(page.locator('#tppBkPanel')).toContainText('from quotation #55');
  await page.fill('#tppB_advance', '25000');
  await page.click('#tppBkBtn');
  await expect(page.locator('#tppBkMsg')).toContainText('quotation confirmed in 🎫 Trips');
  const patch = calls.tb.find(c => c.method === 'PATCH');
  const row = Array.isArray(patch.body) ? patch.body[0] : patch.body;
  expect(row).toMatchObject({ Id: 55, status: 'confirmed', deposit: 25000 });
  expect(row.notes).toContain('PK-00001');
  expect(calls.tb.some(c => c.method === 'POST')).toBe(false); // no second copy

  // 🗑 Delete the other quotation.
  await page.goto(TA('bookings'), { waitUntil: 'domcontentloaded' });
  page.on('dialog', d => d.accept());
  await page.click('.booking-row[data-id="56"] button[title="Delete quotation"]');
  await expect.poll(() => calls.tb.some(c => c.method === 'DELETE'), { timeout: 15000 }).toBe(true);
});

test('departure desk links a booking to its 💬 Lead, 💼 Trip Accounts and each passenger\'s 👤 Profile', async ({ page }) => {
  const { api } = await backend(page, { links: true });
  const a = (await api('POST', '/packages-pro/allotments', { package_id: '12', depart_date: future(30), seats_total: 10, price_adult: 40000 })).allotment
    || (await api('GET', '/packages-pro/allotments')).allotments?.[0];
  const bk = await api('POST', '/packages-pro/bookings', { allotment_id: a.id, name: 'Ravi Kumar', phone: '919876543210', adults: 2,
    passengers: [{ name: 'Ravi Kumar', phone: '919876543210', age: 40, gender: 'male' }, { name: 'Asha Kumar', age: 36, gender: 'female' }] });
  expect(bk.links?.lead_id).toBe('501');
  await page.goto(TA('pkgpro'), { waitUntil: 'domcontentloaded' });
  // file:// has origin "null", so postMessage can't deliver: capture what the desk sends instead.
  await page.evaluate(() => { window._msgs = []; window.postMessage = m => window._msgs.push(m); });
  await page.click('text=💺 Departures & Bookings');
  await page.click('button:has-text("🧭 Manage")');
  const panel = page.locator('#tppBkPanel');
  await expect(panel).toContainText('TRIP-0001');
  await panel.locator('a:has-text("💬 Lead")').click();
  await panel.locator('a:has-text("💼 Accounts")').click();
  await page.click('#tppBkPanel button:has-text("👥 Passengers")');
  await expect(panel.locator('button:has-text("👤 Profile")')).toHaveCount(2);
  await panel.locator('tr:has-text("Asha Kumar"):not(:has(tr)) button:has-text("👤 Profile")').click();
  const sent = () => page.evaluate(() => window._msgs.filter(m => /^ta:(openLead|navigate|openProfile)$/.test(m?.type)));
  await expect.poll(async () => (await sent()).length).toBe(3);
  const msgs = await sent();
  expect(msgs[0]).toEqual({ type: 'ta:openLead', leadId: 501 });
  expect(msgs[1]).toEqual({ type: 'ta:navigate', page: 'tvaccounts', trip: 77 });
  expect(msgs[2].type).toBe('ta:openProfile');
  expect(msgs[2].profileId).toBeGreaterThan(0);
});
