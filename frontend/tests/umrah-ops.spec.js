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
  const env = { DB: d1(), GEMINI_API_KEY: 'test' };
  const deps = {
    requireSession: async req => { const t = (req.headers.get('Authorization') || '').slice(7); return t ? { cid: '7', email: t } : null; },
    getClientById: async () => client, ensureClientColumns: async () => {}, patchClientFields: async (e, id, f) => Object.assign(client, f),
    // 🧰 Pro tools: a fake passport reader (ICAO specimen MRZ) and a fake WhatsApp sender.
    gemini: async () => JSON.stringify({ full_name: 'Anna Erikson', passport_no: 'L898902CB', nationality: 'Utopian', mrz_line1: 'P<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<', mrz_line2: 'L898902C36UTO7408122F2804154ZE184226B<<<<<18' }),
    waSend: async (e, c, cid, body) => { (client._wa ||= []).push(body); return 'wamid.1'; },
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

test('Visas: the small Edit button changes a standalone visa\'s price and the balance follows', async ({ page }) => {
  await backend(page, { umrah_ops_enabled: 'Yes' });
  await page.goto(UO, { waitUntil: 'domcontentloaded' });
  await page.click('text=🛂 Visas');
  await page.click('button:has-text("+ New visa application")');
  await page.locator('#vF [name=price]').fill('550');
  await page.locator('.vapp').first().locator('[name=full_name]').fill('Zuhara Usman');
  await page.click('#modal button:has-text("Create")');
  await expect(page.locator('#app tbody tr')).toContainText('550');
  await page.click('#app tbody tr button:has-text("Edit")');
  await expect(page.locator('#veF [name=price]')).toHaveValue('550');
  await page.locator('#veF [name=price]').fill('600');
  await page.locator('#veF [name=discount]').fill('25');
  // Applicant and visa details are edited in the same form.
  await expect(page.locator('#veF [name=full_name]')).toHaveValue('Zuhara Usman');
  await page.locator('#veF [name=full_name]').fill('ZUHARA USMAN K');
  await page.locator('#veF [name=passport_no]').fill('an708990');
  await page.locator('#veF [name=nationality]').fill('INDIA');
  const types = await page.locator('#veF [name=visa_type] option').allTextContents();
  await page.locator('#veF [name=visa_type]').selectOption(types[types.length - 1]);
  await page.click('#modal button:has-text("Save")');
  await expect(page.locator('#app tbody tr')).toContainText('575');
  await expect(page.locator('#app tbody tr')).toContainText('ZUHARA USMAN K');
  await expect(page.locator('#app tbody tr')).toContainText('AN708990 INDIA');
  await expect(page.locator('#app tbody tr')).toContainText(types[types.length - 1]);
  await page.click('#app tbody tr button:has-text("Open")');
  await page.click('#modal button:has-text("History")');
  await expect(page.locator('#modal')).toContainText('price: 550→600');
  await expect(page.locator('#modal')).toContainText('full_name: Zuhara Usman→ZUHARA USMAN K');
  await expect(page.locator('#modal')).toContainText('passport_no: →AN708990');
  await page.click('#modal button:has-text("✕")');
  // Customer pays 700 → Overpaid by 125; the popup offers to correct the price or refund the extra.
  await page.click('#app tbody tr button:has-text("Open")');
  await page.click('#modal button:has-text("+ Take payment")');
  await page.locator('#payF [name=amount]').fill('700');
  await page.locator('#payF [name=method]').selectOption({ index: 0 });
  const popup = page.waitForEvent('popup');
  await page.click('#modal button:has-text("Save & print receipt")');
  await (await popup).close();
  await expect(page.locator('#app tbody tr')).toContainText('Overpaid · +QAR 125');
  await page.click('#app tbody tr button:has-text("Open")');
  await expect(page.locator('#modal')).toContainText('QAR 125 extra');
  await page.click('#modal button:has-text("Refund QAR 125")');
  await expect(page.locator('#rfF [name=deduction]')).toHaveValue('575');
  await page.click('#modal button:has-text("Cancel")');
  // Correcting the price instead: the form previews the result before saving.
  await page.click('#app tbody tr button:has-text("Open")');
  await page.click('#modal button:has-text("Correct price")');
  await page.locator('#veF [name=price]').fill('725');
  await expect(page.locator('#vePrev')).toContainText('Paid');
  await expect(page.locator('#vePrev')).not.toContainText('Overpaid');
  await page.click('#modal button:has-text("Save")');
  await expect(page.locator('#app tbody tr')).toContainText('Paid');
  await expect(page.locator('#app tbody tr')).not.toContainText('Overpaid');
});

test('Modules: Umrah Finance has its own switch, offered only once Umrah Ops is on', async ({ page }) => {
  const client = await backend(page);
  await page.goto(TA, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#taUfCard')).toContainText('Activate Umrah & Visa Ops first');
  await page.click('#taUoToggleBtn');
  await expect(page.locator('#taUfToggleBtn')).toHaveText('Activate Finance');
  await page.click('#taUfToggleBtn');
  await expect(page.locator('#taUfCard')).toContainText('Active');
  expect(client.umrah_finance_enabled).toBe('Yes');
});

test('Finance: agent with agreed rates → visas at 440 → invoice → payment → statement; reports render', async ({ page }) => {
  await backend(page, { umrah_ops_enabled: 'Yes', umrah_finance_enabled: 'Yes' });
  await page.goto(UO, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#tabs')).toContainText('B2B Agents');
  await page.click('text=🏢 B2B Agents');
  await page.click('button:has-text("+ New agent")');
  await page.locator('#agF [name=name]').fill('Gulf Travel');
  await page.locator('#agF [name=payment_terms_days]').fill('7');
  await page.locator('[data-rate="Saudi multiple entry"]').fill('440');
  await page.click('#modal button:has-text("Save")');
  await expect(page.locator('#app')).toContainText('AG0001');
  // Five visas for the agent from the Visa tab, priced by the agreed rate.
  await page.click('text=🛂 Visas');
  await page.click('button:has-text("+ New visa application")');
  await page.locator('#vF [name=visa_type]').selectOption('Saudi multiple entry');
  await page.locator('#vF [name=agent_id]').selectOption({ label: 'AG0001 · Gulf Travel' });
  for (let i = 0; i < 5; i++) {
    if (i) await page.click('button:has-text("+ Applicant")');
    await page.locator('.vapp').nth(i).locator('[name=full_name]').fill('Applicant ' + i);
  }
  await page.click('#modal button:has-text("Create")');
  await expect(page.locator('#app tbody tr')).toHaveCount(5);
  await expect(page.locator('#app')).toContainText('Gulf Travel');
  // Invoice them from the agent page.
  await page.click('text=🏢 B2B Agents');
  await page.click('tr.click');
  await expect(page.locator('#app')).toContainText('Not yet invoiced (5)');
  let popup = page.waitForEvent('popup');
  await page.click('button:has-text("Create invoice from selected")');
  const inv = await popup;
  await expect(inv.locator('body')).toContainText('INV-00001');
  await expect(inv.locator('body')).toContainText('Qatari Riyals Two Thousand Two Hundred Only');
  await inv.close();
  await expect(page.locator('#app')).toContainText('Everything is invoiced');
  // Payment allocated to the invoice.
  await page.click('button:has-text("+ Receive payment")');
  await page.locator('#arF [name=amount]').fill('2000');
  await expect(page.locator('[data-alloc]')).toHaveValue('2000');
  await page.locator('#arF [name=method]').selectOption('Bank transfer');
  popup = page.waitForEvent('popup');
  await page.click('#modal button:has-text("Save & print receipt")');
  await (await popup).close();
  await expect(page.locator('#app')).toContainText('Partial');
  await page.click('button:has-text("📄 Statement")');
  await expect(page.locator('#soaOut')).toContainText('Closing balance: QAR 200');
  await page.click('#modal .mh button');
  // Reports and suppliers open.
  await page.click('text=📈 Reports');
  await expect(page.locator('#app')).toContainText('Daily sales');
  await page.locator('#app select').first().selectOption('ageing');
  await expect(page.locator('#app')).toContainText('Gulf Travel');
  await page.click('text=🏭 Suppliers & Hamla');
  await expect(page.locator('#app')).toContainText('Hamla settlement');
});

test('Settings → Modules & Tabs: Umrah & Visa Ops and Umrah Finance rows under Travel Agency', async ({ page }) => {
  const client = await backend(page);
  await page.goto('file://' + path.resolve(__dirname, '../dashboard.html'), { waitUntil: 'domcontentloaded' });
  await page.evaluate(rec => {
    document.getElementById('app').classList.add('show');
    document.getElementById('gate')?.style.setProperty('display', 'none');
    // @ts-ignore
    clientId = 7; sessionToken = 'boss@x.com'; clientRecord = rec;
    // @ts-ignore
    try { navigate('modules'); } catch (e) {}
    // @ts-ignore
    initTaSettings();
  }, { ...client });
  await expect(page.locator('#taUoRow')).toBeVisible();
  await expect(page.locator('#taUfRow')).toBeHidden();               // Finance waits for Umrah Ops
  await expect(page.locator('#uoStatusBadge')).toHaveText('— Inactive');
  await page.locator('#cfgUoEnabled').selectOption('Yes');
  await page.click('#saveUoEnabled');
  await expect(page.locator('#uoStatusBadge')).toHaveText('✓ Active');
  await expect(page.locator('#taUfRow')).toBeVisible();
  await page.locator('#cfgUfEnabled').selectOption('Yes');
  await page.click('#saveUfEnabled');
  await expect(page.locator('#ufStatusBadge')).toHaveText('✓ Active');
  expect([client.umrah_ops_enabled, client.umrah_finance_enabled]).toEqual(['Yes', 'Yes']);
  // Turning Umrah Ops off turns Finance off and hides its row.
  await page.locator('#cfgUoEnabled').selectOption('No');
  await page.click('#saveUoEnabled');
  await expect(page.locator('#taUfRow')).toBeHidden();
  expect(client.umrah_finance_enabled).toBe('No');
});

test('⚙️ Travel Settings → 🕌 Umrah Modules switches both modules', async ({ page }) => {
  const client = await backend(page);
  await page.route('**/live-travel/bootstrap', route => route.fulfill({ json: { suppliers: [], searches: [], quotes: [], bookings: [], service_requests: [], wallet: [], wallet_entries: [], agents: [], commissions: [], currency_settings: { default_currency: 'QAR' }, supported_currencies: [], fx: { rates: [] } } }));
  await page.goto('file://' + path.resolve(__dirname, '../live-travel-agency.html') + '?client=7&token=boss@x.com');
  await page.getByRole('button', { name: '⚙️ Travel Settings' }).click();
  await page.getByRole('button', { name: '🕌 Umrah Modules' }).click();
  await expect(page.locator('#ufOn')).toBeDisabled();
  await page.selectOption('#uoOn', '1');
  await expect(page.locator('#ufOn')).toBeEnabled();
  await page.selectOption('#ufOn', '1');
  await page.click('#uoSave');
  await expect(page.locator('#uoMsg')).toContainText('Umrah & Visa Ops on, Finance on');
  expect([client.umrah_ops_enabled, client.umrah_finance_enabled]).toEqual(['Yes', 'Yes']);
});

test('Pro tools: switch, passport reading into the booking form, seat map, alerts and analytics', async ({ page }) => {
  const client = await backend(page, { umrah_ops_enabled: 'Yes', umrah_pro_enabled: 'Yes' });
  client.GEMINI = true;
  await page.goto(UO, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#tabs')).toContainText('Pro tools');
  await page.click('text=🚌 Departures');
  await page.click('button:has-text("+ New departure")');
  await page.locator('#depF [name=depart_date]').fill(new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10)); // within the 14-day alert window
  await page.locator('#depF [name=rate_adult]').fill('850');
  await page.click('#modal button:has-text("Save")');
  await expect(page.locator('#app')).toContainText('💺 Seat map');
  // Read a passport photo into traveller 1 (MRZ check digits pass for the specimen).
  await page.click('button:has-text("+ New booking")');
  await page.locator('#pxList .px[data-i="0"] input[type=file]').setInputFiles({ name: 'p.jpg', mimeType: 'image/jpeg', buffer: Buffer.from([1, 2, 3]) });
  await expect(page.locator('#pxList [data-k=passport_no]')).toHaveValue('L898902C3');
  await expect(page.locator('#pxList [data-k=full_name]')).toHaveValue('ANNA MARIA ERIKSSON');
  await expect(page.locator('#pxList')).toContainText('Verified from the passport');
  await page.locator('#bkHead [name=wa_consent]').check();
  await page.click('#bkSave');
  await expect(page.locator('#modal')).toContainText('UB-000001');
  await page.click('#modal .mh button:has-text("✕")');
  // Seat map: auto-seat and save.
  await page.click('button:has-text("💺 Seat map")');
  await expect(page.locator('#modal')).toContainText('Not seated (1)');
  await page.click('button:has-text("Auto-seat families together")');
  await expect(page.locator('#modal')).toContainText('Everyone has a seat');
  await page.click('button:has-text("Save seats")');
  await expect(page.locator('#modal')).toBeHidden();
  // Alerts on the dashboard and the analytics page.
  await page.click('text=📊 Dashboard');
  await expect(page.locator('#app')).toContainText('Needs attention');
  await page.click('text=📈 Analytics');
  await expect(page.locator('#app')).toContainText('Occupancy by departure');
  await page.click('text=🧰 Pro tools');
  await expect(page.locator('#app')).toContainText('Automated WhatsApp messages');
});

test('Modules: Umrah Pro tools has its own switch', async ({ page }) => {
  const client = await backend(page, { umrah_ops_enabled: 'Yes' });
  await page.goto(TA, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#taUpToggleBtn')).toHaveText('Activate Pro tools');
  await page.click('#taUpToggleBtn');
  await expect(page.locator('#taUpCard')).toContainText('Active');
  expect(client.umrah_pro_enabled).toBe('Yes');
});
