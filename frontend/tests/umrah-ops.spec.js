// 🕌 Umrah & Visa Ops (umrah-ops.html + the Travel Agency 🧩 Modules tab). The /umrah-ops/* calls are
// answered by the real worker handler (cloudflare-worker/umrah-ops-routes.js) on an in-memory
// SQLite database, so these exercise the page and the server rules together.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { handleUmrahOps } from '../../cloudflare-worker/umrah-ops-routes.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WORKER = 'https://leadvyne-api-proxy.leadvyne.workers.dev';
const UO = 'file://' + path.resolve(__dirname, '../umrah-ops.html') + '?client=7&token=boss@x.com';
const TA = 'file://' + path.resolve(__dirname, '../travel-agency.html') + '?client=7&token=boss@x.com&tab=modules';
const ids = { packages: 'tp', bookings: 'tb', cases: 'tc', itineraries: 'ti', umrah_groups: 'tu' };

function d1() {
  const db = new DatabaseSync(':memory:');
  const norm = a => a.map(v => v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v);
  const exec = (sql, args, mode) => {
    const st = db.prepare(sql);
    if (mode === 'first') { const r = st.get(...norm(args)); return r ? { ...r } : null; }
    if (mode === 'all') return { results: st.all(...norm(args)).map(r => ({ ...r })) };
    const r = st.run(...norm(args)); return { meta: { changes: Number(r.changes) } };
  };
  const stmt = (sql, args = []) => ({ sql, args, bind: (...a) => stmt(sql, a), first: async () => exec(sql, args, 'first'), all: async () => exec(sql, args, 'all'), run: async () => exec(sql, args, 'run') });
  return { prepare: sql => stmt(sql), batch: async list => { db.exec('BEGIN'); try { const o = list.map(s => exec(s.sql, s.args, 'run')); db.exec('COMMIT'); return o; } catch (e) { db.exec('ROLLBACK'); throw e; } } };
}

async function backend(page, clientExtra = {}) {
  const client = { Id: 7, client_name: 'Al Test Tours', ta_enabled: 'Yes', ta_table_ids: JSON.stringify(ids), authentik_email: 'boss@x.com', team_emails: 'boss@x.com,sales@x.com', ...clientExtra };
  const env = { DB: d1() };
  const deps = {
    requireSession: async req => { const t = (req.headers.get('Authorization') || '').slice(7); return t ? { cid: '7', email: t } : null; },
    getClientById: async () => client, ensureClientColumns: async () => {}, patchClientFields: async (e, id, f) => Object.assign(client, f),
    json: (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'Content-Type': 'application/json' } }),
  };
  await page.route('**/*', async route => {
    const req = route.request(), url = req.url();
    if (url.startsWith('file://')) return route.continue();
    if (!url.startsWith(WORKER)) return route.abort();
    const u = new URL(url);
    if (u.pathname.startsWith('/umrah-ops/')) {
      const res = await handleUmrahOps(new Request(url, { method: req.method(), headers: req.headers(), body: ['GET', 'HEAD'].includes(req.method()) ? undefined : req.postDataBuffer() }), env, deps);
      return route.fulfill({ status: res.status, headers: Object.fromEntries(res.headers), body: Buffer.from(await res.arrayBuffer()) });
    }
    if (u.pathname.endsWith('/records/7')) return route.fulfill({ json: client });
    if (u.pathname.includes('/meta/')) return route.fulfill({ status: 404, json: { msg: 'Not found' } });
    return route.fulfill({ json: { list: [] } });
  });
  return client;
}

test('Travel Agency → Modules: Umrah Ops is hidden until activated, then its tab appears', async ({ page }) => {
  const client = await backend(page);
  await page.goto(TA, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#taUoCard')).toContainText('Umrah & Visa Ops');
  await expect(page.locator('#taUoCard')).toContainText('Off');
  await expect(page.locator('#taUoTab')).toBeHidden();
  await page.click('#taUoToggleBtn');
  await expect(page.locator('#taUoCard')).toContainText('Active');
  await expect(page.locator('#taUoTab')).toBeVisible();
  expect(client.umrah_ops_enabled).toBe('Yes');
});

test('Umrah Ops page refuses to open before activation', async ({ page }) => {
  await backend(page);
  await page.goto(UO, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#app')).toContainText("isn't activated");
  await expect(page.locator('#tabs')).toBeHidden();
});

test('departure → family booking with a free child → payment → visa queue → Excel manifest', async ({ page }) => {
  await backend(page, { umrah_ops_enabled: 'Yes' });
  await page.goto(UO, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#tabs')).toContainText('Departures');
  // New departure with a 25-seat VIP bus.
  await page.click('text=🚌 Departures');
  await page.click('button:has-text("+ New departure")');
  const f = page.locator('#depF');
  await f.locator('[name=package]').selectOption('7 days VIP');
  await f.locator('[name=depart_date]').fill('2026-12-19');
  await f.locator('[name=return_date]').fill('2026-12-25');
  await f.locator('[name=rate_adult]').fill('850');
  await f.locator('[name=visa_rate]').fill('450');
  await f.locator('.busrow [name=bus_type]').selectOption('vip');
  await page.click('#modal button:has-text("Save")');
  await expect(page.locator('#app')).toContainText('7 days VIP · 19 Dec 2026');
  await expect(page.locator('#app')).toContainText('25 free of 25');
  // Family of four, one child free.
  await page.click('button:has-text("+ New booking")');
  await page.locator('#bkHead [name=main_phone]').fill('+974 5550 0000');
  const names = ['Father', 'Mother', 'Son', 'Kid'];
  for (let i = 0; i < 4; i++) {
    if (i) await page.click('button:has-text("+ Add traveller")');
    const card = page.locator(`#pxList .px[data-i="${i}"]`);
    await card.locator('[data-k=full_name]').fill(names[i]);
    await card.locator('[data-k=passport_no]').fill('P' + (100 + i));
  }
  await page.locator('#pxList .px[data-i="3"] [data-k=pax_type]').selectOption('child');
  await page.locator('#pxList .px[data-i="3"] [data-k=chargeable]').uncheck();
  await expect(page.locator('#bkSum')).toContainText('QAR 4,350');
  await page.click('#bkSave');
  await expect(page.locator('#modal')).toContainText('UB-000001');
  await expect(page.locator('#modal')).toContainText('4 pax / 4 seats');
  // Advance by Fawran → partial.
  await page.click('#modal button:has-text("+ Take payment")');
  await page.locator('#payF [name=amount]').fill('1000');
  await page.locator('#payF [name=method]').selectOption('Fawran');
  const popup = page.waitForEvent('popup');
  await page.click('#modal button:has-text("Save & print receipt")');
  const receipt = await popup;
  await expect(receipt.locator('body')).toContainText('Qatari Riyals One Thousand Only');
  await receipt.close();
  await expect(page.locator('#modal')).toContainText('RC-000001');
  await expect(page.locator('#modal')).toContainText('Partial');
  await page.click('#modal .mh button:has-text("✕")');
  await expect(page.locator('#app')).toContainText('21 free of 25');
  // The same passport can't go on this departure twice.
  await page.click('button:has-text("+ New booking")');
  await page.locator('#pxList [data-k=full_name]').fill('Copy');
  await page.locator('#pxList [data-k=passport_no]').fill('P100');
  await page.click('#bkSave');
  await expect(page.locator('#bkErr')).toContainText('already booked');
  await page.click('#modal .mh button:has-text("✕")');
  // Four linked visas in the queue, paid through the booking.
  await page.click('text=🛂 Visas');
  await expect(page.locator('#app tbody tr')).toHaveCount(4);
  await expect(page.locator('#app')).toContainText('via booking');
  // Manifest as Excel.
  await page.click('text=🚌 Departures');
  await page.click('tr.click');
  const dl = page.waitForEvent('download');
  await page.click('button:has-text("⬇️ Excel")');
  const file = await dl;
  expect(file.suggestedFilename()).toBe('manifest-2026-12-19-7_days_VIP.xlsx');
});

test.describe('travel workspace nav', () => {
  test.use({ viewport: { width: 1400, height: 900 } });
  const dashboardUrl = 'file://' + path.resolve(__dirname, '../dashboard.html');
  async function open(page, rec) {
    await page.route('**/*', route => (route.request().url().startsWith('file://') ? route.continue() : route.abort()));
    await page.goto(dashboardUrl, { waitUntil: 'domcontentloaded' });
    await page.evaluate(rec => {
      document.getElementById('app').classList.add('show');
      document.getElementById('gate')?.style.setProperty('display', 'none');
      try { localStorage.removeItem('lv_travel_view_7'); } catch (e) {}
      // @ts-ignore
      clientId = 7; clientRecord = rec; sessionToken = 't'; myEmail = ''; allLeads = [];
      // @ts-ignore
      applyTheme(rec.industry); navigate('travelhome');
    }, rec);
  }
  test('Umrah & Visa Ops shows under Operations only once activated, and follows the Modules switch', async ({ page }) => {
    await open(page, { industry: 'travel', ta_enabled: 'Yes' });
    const item = page.locator('#travelNav .dnTab[data-page="tvumrahops"]');
    await expect(page.locator('#travelNav')).toBeVisible();
    await expect(item).toHaveCount(0);
    await expect(page.locator('#travelNav .dnTab[data-page="tvmodules"]')).toHaveCount(1);
    // What the 'uo:settings' message from travel-agency.html does after "Activate module" (file://
    // pages report origin 'null', which that listener rightly rejects, so apply it directly).
    // @ts-ignore
    await page.evaluate(() => { clientRecord.umrah_ops_enabled = 'Yes'; tvBuildDesktopNav(); });
    await expect(item).toHaveCount(1);
    // @ts-ignore
    await page.evaluate(() => navigate('tvumrahops'));
    await expect(page.locator('#tvUmrahOpsFrame')).toHaveAttribute('src', /umrah-ops\.html\?client=7&token=t&embed=1/);
  });
  test('stays hidden while Travel Agency itself is off', async ({ page }) => {
    await open(page, { industry: 'travel', ta_enabled: 'No', umrah_ops_enabled: 'Yes' });
    await expect(page.locator('#travelNav .dnTab[data-page="tvumrahops"]')).toHaveCount(0);
  });
});
