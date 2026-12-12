// 📦 Travel Packages Pro (travel-agency.html → 🧩 Modules + the 📦 Travel Packages Pro tab). The
// /packages-pro/* calls are answered by the real worker handler (cloudflare-worker/packages-pro-routes.js)
// on an in-memory SQLite database, so these exercise the page and the server rules together.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { handlePackagesPro } from '../../cloudflare-worker/packages-pro-routes.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WORKER = 'https://leadvyne-api-proxy.leadvyne.workers.dev';
const TA = tab => 'file://' + path.resolve(__dirname, '../travel-agency.html') + `?client=7&token=boss@x.com&tab=${tab}`;
const ids = { packages: 'tp', bookings: 'tb', cases: 'tc', itineraries: 'ti', umrah_groups: 'tu' };
const PKGS = [
  { Id: 11, name: 'Malaysia Delight', destination: 'Kuala Lumpur, Genting', nights: 4, sell_price: 42000, region: 'international', currency: 'INR' },
  { Id: 12, name: 'Bali Escape', destination: 'Bali', nights: 5, sell_price: 55000, region: 'international', currency: 'INR' },
];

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

async function backend(page, clientExtra = {}) {
  const client = { Id: 7, client_name: 'Sky Travels', ta_enabled: 'Yes', ta_table_ids: JSON.stringify(ids), authentik_email: 'boss@x.com', team_emails: 'boss@x.com,sales@x.com', ...clientExtra };
  const env = { DB: d1() };
  const taBookings = [];
  const deps = {
    requireSession: async req => { const t = (req.headers.get('Authorization') || '').slice(7); return t ? { cid: '7', email: t } : null; },
    getClientById: async () => client, ensureClientColumns: async () => {}, patchClientFields: async (e, id, f) => Object.assign(client, f),
    readTa: async (e, c, cid, kind) => ({ packages: PKGS, visas: [{ Id: 5, visa_country: 'Malaysia', visa_type: 'eVisa' }] }[kind] || []),
    waSend: async (e, c, cid, body) => { (client._wa ||= []).push(body); return 'wamid.1'; },
    json: (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'Content-Type': 'application/json' } }),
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
    if (u.pathname.includes('/meta/')) return route.fulfill({ status: 404, json: { msg: 'Not found' } });
    if (u.pathname.includes('/tables/tb/records') && req.method() === 'POST') { const b = JSON.parse(req.postData() || '{}'); taBookings.push(b); return route.fulfill({ json: { Id: 900, ...b } }); }
    if (u.pathname.includes('/tables/tp/records')) return route.fulfill({ json: { list: PKGS } });
    return route.fulfill({ json: { list: [] } });
  });
  return { client, taBookings };
}

test('Modules: Travel Packages Pro is hidden until activated, then its tab appears with every feature on', async ({ page }) => {
  const { client } = await backend(page);
  await page.goto(TA('modules'), { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#taTppCard')).toContainText('Travel Packages Pro');
  await expect(page.locator('#taTppCard')).toContainText('Off');
  await expect(page.locator('#taTppTab')).toBeHidden();
  // The existing Packages tab is untouched.
  await expect(page.locator('.ta-tab[data-ta="packages"]')).toBeVisible();
  await page.click('#taTppToggleBtn');
  await expect(page.locator('#taTppCard')).toContainText('Active · 16/16 features');
  await expect(page.locator('#taTppTab')).toBeVisible();
  expect(client.pkg_pro_enabled).toBe('Yes');
  await page.click('#taTppTab');
  await expect(page.locator('#tppRoot')).toContainText('How your packages flow');
  await expect(page.locator('#tppRoot')).toContainText('Malaysia Delight');
});

test('departure → booking blocks seats, creates ops tasks, visa pack, instalments and a 🎫 Bookings copy', async ({ page }) => {
  const { client, taBookings } = await backend(page);
  // Activate through the API the page uses, then open the tab.
  await page.goto(TA('modules'), { waitUntil: 'domcontentloaded' });
  await page.click('#taTppToggleBtn');
  await expect(page.locator('#taTppTab')).toBeVisible();
  await page.click('#taTppTab');
  await page.click('text=💺 Departures & Bookings');
  await page.click('text=+ New departure');
  await page.selectOption('#tppD_package_id', '11');
  const d = new Date(Date.now() + 40 * 86400000).toISOString().slice(0, 10);
  await page.fill('#tppD_depart_date', d);
  await page.fill('#tppD_seats_total', '3');
  await page.click('text=Add departure');
  await expect(page.locator('#tppBody')).toContainText('Malaysia Delight');
  await page.click('button:has-text("+ Book")');
  await page.fill('#tppB_name', 'Aisha');
  await page.fill('#tppB_phone', '+971501112222');
  await page.fill('#tppB_adults', '2');
  await page.check('#tppB_consent');
  await page.click('#tppBkBtn');
  await expect(page.locator('#tppBkMsg')).toContainText('confirmed');
  await expect(page.locator('#tppBkMsg')).toContainText('added to 🎫 Bookings');
  await expect(page.locator('#tppBkResult')).toContainText('Visa pack attached: Malaysia');
  await expect(page.locator('#tppBkResult')).toContainText('Deposit');
  await expect(page.locator('#tppBkResult')).toContainText('ops tasks created');
  expect(taBookings[0]).toMatchObject({ client_name: 'Aisha', package_name: 'Malaysia Delight', pax: 2, status: 'confirmed' });
  expect(client._wa.some(m => /Booking confirmed/.test(m.text?.body || ''))).toBe(true);
  // Only 1 seat left: a second 2-person booking is refused.
  await page.fill('#tppB_name', 'Omar');
  await page.click('#tppBkBtn');
  await expect(page.locator('#tppBkMsg')).toContainText('Not enough space');
  // Ops tasks list.
  await page.click('text=🧾 Ops Tasks');
  await expect(page.locator('#tppBody')).toContainText('Collect 2 passport copies');
});

test('Settings: switching a feature off also switches off what depends on it and hides its tab', async ({ page }) => {
  await backend(page);
  await page.goto(TA('modules'), { waitUntil: 'domcontentloaded' });
  await page.click('#taTppToggleBtn');
  await page.click('#taTppTab');
  await page.click('text=⚙️ Settings');
  const box = name => page.locator(`input[type=checkbox][onchange^="tppFeature('${name}'"]`);
  await box('allotment').uncheck();
  await expect(box('booking_ops')).not.toBeChecked();
  await expect(box('reviews')).not.toBeChecked();
  await expect(page.locator('text=💺 Departures & Bookings')).toHaveCount(0);
  await expect(page.locator('text=🧾 Ops Tasks')).toHaveCount(0);
  // Turning a dependant back on brings what it needs with it.
  await box('reviews').check();
  await expect(box('allotment')).toBeChecked();
  await expect(box('trip_messages')).toBeChecked();
});
