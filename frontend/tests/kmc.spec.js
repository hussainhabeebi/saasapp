// KMC (frontend/kmc.html + kmc.js): Kerala Mountaineering Club's dashboard skin (custom_dashboard
// 'kmc'). NocoDB and the session are mocked; /kmc/* runs the real Worker module
// (cloudflare-worker/kmc-trips.js) on in-memory SQLite, so the screens exercise the real rules.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sqliteD1 } from '../../cloudflare-worker/umrah-test-env.js';
import { handleKmc } from '../../cloudflare-worker/kmc-trips.js';
import { fakeMeta } from '../../cloudflare-worker/kmc-templates-fake.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pageUrl = 'file://' + path.resolve(__dirname, '../kmc.html');
const WORKER = 'https://leadvyne-api-proxy.leadvyne.workers.dev';
const OWNER = 'owner@kmc.example', ACC = 'acc@kmc.example', COORD = 'coord@kmc.example';
const now = new Date().toISOString();
const today = (() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; })();

function client(extra = {}) {
  return { Id: 9, client_name: 'Kerala Mountaineering Club', industry: 'travel', ta_enabled: 'Yes', authentik_email: OWNER,
    team_emails: `${ACC},${COORD}`, team_names: JSON.stringify({ [ACC]: 'Asha Accounts', [COORD]: 'Cyril Coord' }),
    team_permissions: '{}', custom_dashboard: 'kmc', flow_json: '{}', ...extra };
}
const LEADS = () => [
  { Id: 31, Name: 'Nikhil Varma', Phone: '919847000031', Owner: ACC, Date: now, Stage: 'new', Destination: 'Hampta Pass' },
  { Id: 32, Name: 'Meera Nair', Phone: '919847000032', Owner: ACC, Date: now, Stage: 'new', TravelStatus: 'quote_sent', TravelStatusAt: now },
  { Id: 33, Name: 'Old Customer', Phone: '919847000033', Owner: '', Date: now, Stage: 'won', TravelStatus: 'booking_closed' },
];

async function boot(page, { me = OWNER, clientExtra = {}, hash = '', db, leadPatch = {}, query = '', crm } = {}) {
  const env = { DB: db || sqliteD1() };
  const clientState = client(clientExtra);
  const leads = LEADS();
  for (const [id, patch] of Object.entries(leadPatch)) Object.assign(leads.find(l => l.Id === Number(id)), patch);
  const calls = [];
  const deps = {
    requireSession: async req => ({ cid: '9', email: (req.headers.get('Authorization') || '').slice(7) }),
    getClient: async () => clientState, crm,
    json: (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'Content-Type': 'application/json' } }),
  };
  await page.addInitScript(({ me }) => { localStorage.setItem('lv_session', me); localStorage.setItem('lv_me_email', me); window.print = () => { window.__printed = (window.__printed || 0) + 1; }; }, { me });
  await page.route('**/*', async route => {
    const req = route.request(); const url = req.url(); const m = req.method();
    if (url.startsWith('file://')) return route.continue();
    if (!url.startsWith(WORKER)) return route.abort();
    const p = url.slice(WORKER.length);
    let body = null; try { body = req.postData() ? JSON.parse(req.postData()) : null; } catch (e) {}
    calls.push({ m, p, body });
    if (p.startsWith('/kmc/')) {
      const res = await handleKmc(new Request(url, { method: m, headers: { Authorization: req.headers()['authorization'] || '', 'Content-Type': 'application/json' }, body: m === 'POST' ? req.postData() : undefined }), env, deps);
      return route.fulfill({ status: res.status, contentType: 'application/json', body: await res.text() });
    }
    if (p === '/session/me') return route.fulfill({ json: { client_id: '9', client: clientState, email: me } });
    if (p.startsWith('/nocodb/api/v2/meta/tables/')) return route.fulfill({ json: { columns: ['Id', 'Name', 'Phone', 'Owner', 'Date', 'Stage', 'Destination', 'TravelStatus', 'TravelStatusAt', 'TravelStatusBy', 'TravelFollowUpAt', 'TravelLostReason', 'TravelStatusLog'].map(title => ({ title })) } });
    if (/\/nocodb\/api\/v2\/tables\/mxl33bg4wi70fqj\/records/.test(p) && m === 'PATCH') { Object.assign(clientState, body); return route.fulfill({ json: [{ Id: 9 }] }); }
    if (/\/nocodb\/api\/v2\/tables\/[^/]+\/records/.test(p)) {
      if (m === 'DELETE') { const i = leads.findIndex(l => l.Id === body.Id); if (i >= 0) leads.splice(i, 1); return route.fulfill({ json: { Id: body.Id } }); }
      if (m === 'PATCH') { const rows = Array.isArray(body) ? body : [body]; rows.forEach(r => Object.assign(leads.find(l => l.Id === r.Id) || {}, r)); return route.fulfill({ json: rows.map(r => ({ Id: r.Id })) }); }
      return route.fulfill({ json: { list: leads, pageInfo: { isLastPage: true } } });
    }
    return route.fulfill({ json: {} });
  });
  await page.goto(pageUrl + query + (hash ? '#' + hash : ''));
  await expect(page.locator('#app')).toBeVisible();
  return { calls, leads, clientState, env };
}
async function fill(page, k, v) {
  const el = page.locator(`.modal [data-k="${k}"]`);
  const tag = await el.evaluate(e => e.tagName);
  if (tag === 'SELECT') await el.selectOption(String(v)); else await el.fill(String(v));
}
const save = page => page.locator('.modal [data-save]').click();

test('owner: trip → two batches → passengers → instalments → receipt; dashboard totals', async ({ page }) => {
  let answer = true;
  page.on('dialog', d => answer ? d.accept() : d.dismiss());
  const { calls } = await boot(page, { hash: 'trips' });
  await expect(page.locator('#page-trips h1')).toHaveText('Trips & Departure Batches');
  // Modules inside the page.
  for (const lbl of ['Travel Inbox', 'Campaigns', 'Drip Builder', 'Message Library', 'Quotes & Itineraries', 'Trips & Bookings', 'Passenger Ledger', 'Expense Register'])
    await expect(page.locator('#sideNav')).toContainText(lbl);

  await page.locator('[data-act="newTrip"]').first().click();
  await fill(page, 'name', 'Hampta Pass Trek'); await save(page);
  // A new trip opens the first batch form.
  await fill(page, 'code', 'hmp-may-01'); await fill(page, 'depart_date', '2027-05-10'); await fill(page, 'coordinator', COORD); await save(page);
  await page.locator('[data-act="newDep"]').click();
  await fill(page, 'code', 'HMP-JUN-01'); await fill(page, 'depart_date', '2027-06-07'); await save(page);
  await expect(page.locator('#page-trips tbody tr')).toHaveCount(2);
  await expect(page.locator('#page-trips')).toContainText('HMP-MAY-01');

  await page.locator('#sideNav [data-page="ledger"]').click();
  for (const [dep, name, cost] of [['HMP-MAY-01', 'Anu Joseph', 20000], ['HMP-MAY-01', 'Biju Thomas', 20000], ['HMP-JUN-01', 'Chitra K', 18000]]) {
    answer = false;   // "Record the advance now?" — not now
    await page.locator('#page-ledger [data-act="newPax"]').click();
    const opt = page.locator('.modal [data-k="departure_id"] option', { hasText: dep });
    await page.locator('.modal [data-k="departure_id"]').selectOption(await opt.getAttribute('value'));
    await fill(page, 'name', name); await fill(page, 'phone', '9847012345'); await fill(page, 'package_cost', cost);
    const asked = page.waitForEvent('dialog'); await save(page); await asked;
    await expect(page.locator('.modal')).toHaveCount(0);
  }
  answer = true;
  await expect(page.locator('#page-ledger tbody tr')).toHaveCount(3);
  await expect(page.locator('#page-ledger tbody tr').first()).toContainText('Not Paid');

  // Advance recorded but not verified: does not count yet.
  await page.locator('#page-ledger tr', { hasText: 'Anu Joseph' }).locator('[data-act="newPay"]').click();
  await fill(page, 'amount', 5000); await fill(page, 'reference', 'UTR111'); await save(page);
  await expect(page.locator('#page-ledger tr', { hasText: 'Anu Joseph' })).toContainText('to verify');
  await expect(page.locator('#page-ledger tr', { hasText: 'Anu Joseph' })).toContainText('Not Paid');
  // Verify from the payments page → receipt number; receipt prints.
  await page.locator('#btnVerifyQ').click();
  await expect(page.locator('#page-payments')).toContainText('Awaiting verification');
  await page.locator('#page-payments [data-act="verify"]').click();
  await expect(page.locator('#page-payments')).toContainText('No payments match');   // the queue is empty now
  await page.locator('#pyS').selectOption('');
  await expect(page.locator('#page-payments')).toContainText('KMC-R-00001');
  // A verified payment opens its receipt, ready to print or send.
  await page.locator('.modal [data-close]').first().click();
  await page.locator('#page-payments [data-act="receipt"]').first().click();
  await expect(page.locator('#printArea')).toContainText('PAYMENT RECEIPT');
  await expect(page.locator('#printArea')).toContainText('Anu Joseph');
  await expect(page.locator('#printArea')).toContainText('₹15,000');            // balance after this payment
  expect(await page.evaluate(() => window.__printed)).toBe(1);

  // 1st instalment, verified straight away; duplicate reference refused.
  await page.locator('#sideNav [data-page="ledger"]').click();
  await page.locator('#page-ledger tr', { hasText: 'Anu Joseph' }).locator('[data-act="newPay"]').click();
  await expect(page.locator('.modal [data-k="instalment"]')).toHaveValue('i1');
  await fill(page, 'amount', 7000); await fill(page, 'reference', 'utr-111'); await page.locator('.modal [data-k="verify"]').check(); await save(page);
  await expect(page.locator('.modal [data-err]')).toContainText('already recorded');
  await fill(page, 'reference', 'UTR222'); await save(page);
  await page.locator('.modal [data-print]').waitFor(); await page.locator('.modal [data-close]').first().click();
  await expect(page.locator('#page-ledger tr', { hasText: 'Anu Joseph' })).toContainText('Part Paid');
  await expect(page.locator('#page-ledger tr', { hasText: 'Anu Joseph' })).toContainText('₹8,000');

  // Expense on the May batch, then the dashboard and departure-wise report.
  await page.locator('#sideNav [data-page="expenses"]').click();
  await page.locator('#page-expenses [data-act="newExp"]').click();
  await page.locator('.modal [data-k="departure_id"]').selectOption(await page.locator('.modal [data-k="departure_id"] option', { hasText: 'HMP-MAY-01' }).getAttribute('value'));
  await fill(page, 'amount', 4000); await fill(page, 'vendor', 'Tempo traveller'); await save(page);
  await page.locator('#sideNav [data-page="reports"]').click();
  const may = page.locator('#page-reports tbody tr', { hasText: 'HMP-MAY-01' });
  await expect(may).toContainText('₹40,000'); await expect(may).toContainText('₹12,000'); await expect(may).toContainText('₹28,000'); await expect(may).toContainText('₹8,000');
  await expect(page.locator('#page-reports tbody tr', { hasText: 'TOTAL' })).toContainText('₹58,000');
  const dl = page.waitForEvent('download'); await page.locator('#rpX').click(); expect((await dl).suggestedFilename()).toMatch(/KMC Departure-wise summary .*\.xlsx$/);
  await page.locator('#sideNav [data-page="dashboard"]').click();
  await expect(page.locator('#page-dashboard')).toContainText('Net collection');
  await expect(page.locator('#page-dashboard .kpi', { hasText: 'Amount received' })).toContainText('₹12,000');
  expect(calls.some(c => c.p === '/kmc/payments/verify')).toBe(true);
});

test('pipeline: KMC stages, install on the account, follow-up date, lost reason', async ({ page }) => {
  const { leads, clientState } = await boot(page, { hash: 'pipeline' });
  await expect(page.locator('#page-pipeline .col-h').first()).toContainText('New Enquiry');
  await expect(page.locator('#page-pipeline .col')).toHaveCount(12);
  await expect(page.locator('[data-col="quote_sent"]')).toContainText('Meera Nair');

  page.once('dialog', d => d.accept());
  await page.locator('#page-pipeline [data-act="installStages"]').click();
  await expect.poll(() => JSON.parse(clientState.flow_json).travelStages?.map(s => s.key).slice(0, 3)).toEqual(['new', 'not_reachable', 'c_qualified']);
  await expect(page.locator('#page-pipeline .notice')).toHaveCount(0);

  await page.locator('[data-stage="31"]').selectOption('follow_up_pending');
  await fill(page, 'd', '2027-01-05'); await save(page);
  await expect.poll(() => leads[0].TravelStatus).toBe('follow_up_pending');
  expect(leads[0].TravelFollowUpAt).toBe('2027-01-05');
  expect(JSON.parse(leads[0].TravelStatusLog)[0]).toMatchObject({ from: 'new', to: 'follow_up_pending' });

  await page.locator('[data-stage="32"]').selectOption('lost');
  await fill(page, 'r', 'Price too high'); await save(page);
  await expect.poll(() => leads[1].Stage).toBe('lost');
  expect(leads[1].TravelLostReason).toBe('Price too high');
});

test('pipeline: closing a booking without an advance asks first', async ({ page }) => {
  await boot(page, { hash: 'pipeline' });
  await page.locator('[data-stage="31"]').selectOption('booking_closed');
  await expect(page.locator('.modal h3')).toHaveText('Advance not recorded yet');
  await expect(page.locator('.modal')).toContainText('not added as a passenger');
  await page.locator('.modal [data-book]').click();
  await expect(page.locator('.toast')).toContainText('Create a trip and a departure batch first');
});

test('coordinator: only their batch, no money, no payments / reports pages', async ({ page }) => {
  const db = sqliteD1();
  const env = { DB: db };
  const deps = { requireSession: async req => ({ cid: '9', email: (req.headers.get('Authorization') || '').slice(7) }), getClient: async () => client(), json: (d, s = 200) => new Response(JSON.stringify(d), { status: s }) };
  const call = (who, p, b) => handleKmc(new Request(WORKER + p, { method: 'POST', headers: { Authorization: 'Bearer ' + who }, body: JSON.stringify(b) }), env, deps).then(r => r.json());
  const t = await call(OWNER, '/kmc/trips', { name: 'Chembra Peak' });
  const d1 = await call(OWNER, '/kmc/departures', { trip_id: t.id, code: 'CHB-01', depart_date: '2027-02-01', coordinator: COORD });
  const d2 = await call(OWNER, '/kmc/departures', { trip_id: t.id, code: 'CHB-02', depart_date: '2027-03-01' });
  await call(OWNER, '/kmc/passengers', { departure_id: d1.id, name: 'Dev P', package_cost: 3000 });
  await call(OWNER, '/kmc/passengers', { departure_id: d2.id, name: 'Elsa M', package_cost: 3000 });
  await boot(page, { me: COORD, db, hash: 'ledger' });
  await expect(page.locator('#meRole')).toHaveText('Coordinator');
  await expect(page.locator('#page-ledger tbody tr')).toHaveCount(1);
  await expect(page.locator('#page-ledger')).toContainText('Dev P');
  await expect(page.locator('#page-ledger')).not.toContainText('Package cost');
  for (const p of ['payments', 'expenses', 'reports', 'settings']) await expect(page.locator(`#sideNav [data-page="${p}"]`)).toHaveCount(0);
  await expect(page.locator('#page-ledger [data-act="newPax"]')).toHaveCount(0);
});

test('message library and settings (instalment labels, roles)', async ({ page }) => {
  page.on('dialog', d => d.accept());
  const { env } = await boot(page, { hash: 'library' });
  await expect(page.locator('#page-library .lib-st:not(.lib-wa)')).toHaveCount(11);
  await page.locator('#libQ').fill('balance');
  await expect(page.locator('#page-library .lib-st[open]').first()).toContainText('Balance Payment Pending');
  await page.locator('#sideNav [data-page="settings"]').click();
  await page.locator('[data-ik="advance"]').fill('Booking amount');
  await page.locator('#insSave').click();
  await expect(page.locator('.toast').last()).toContainText('Instalments saved');
  await page.locator(`[data-role="${ACC}"]`).selectOption('accounts');
  await page.locator('#roleSave').click();
  await expect(page.locator('.toast').last()).toContainText('Roles saved');
  await page.locator('#plTerms').fill('1. Carry a valid ID.\n2. Follow the leader.'); await page.locator('#plCancel').fill('Within 7 days: no refund.');
  await page.locator('#plSave').click(); await expect(page.locator('.toast').last()).toContainText('Terms and cancellation policy saved');
  await page.reload(); await expect(page.locator('#plTerms')).toHaveValue('1. Carry a valid ID.\n2. Follow the leader.'); await expect(page.locator('#plCancel')).toHaveValue('Within 7 days: no refund.');
  const row = await env.DB.prepare('SELECT json FROM kmc_settings WHERE client_id=9').first();
  const s = JSON.parse(row.json);
  expect(s.instalments[0].label).toBe('Booking amount'); expect(s.roles[ACC]).toBe('accounts');
});

test('message library: templates with their status, fix a rejected one, edit and send a message', async ({ page }) => {
  const meta = fakeMeta([
    { id: '1', name: 'welcome_kmc', language: 'en', status: 'APPROVED', category: 'MARKETING', components: [{ type: 'BODY', text: 'Welcome to KMC, how can we help?' }] },
    { id: '2', name: 'old_offer', language: 'en', status: 'REJECTED', rejected_reason: 'INVALID_FORMAT', category: 'MARKETING', components: [{ type: 'BODY', text: 'Offer offer offer now' }] },
  ]);
  const real = globalThis.fetch; globalThis.fetch = meta.fetch;
  try {
    await boot(page, { hash: 'library', crm: { templateCreds: async () => meta.creds } });
    const wa = page.locator('.lib-wa');
    await expect(wa.locator('summary')).toContainText('1 to fix');
    await wa.locator('summary').click();
    await expect(wa.locator('.wt').first()).toContainText('invalid format');
    await wa.locator('.wt').first().getByText('Fix & resubmit').click();
    await fill(page, 'body', 'Our new Kashmir trip is open for booking.'); await save(page);
    await expect(wa.locator('summary')).toContainText('1 in review');
    await expect(wa).toHaveAttribute('open', '');
    expect(meta.list[1].components[0].text).toBe('Our new Kashmir trip is open for booking.');
    await page.locator('.lib-st summary', { hasText: '4.1 New Enquiry' }).click();
    const first = page.locator('[data-sec="4.1"] .drip').first();
    await first.locator('[data-lt="new:0:en"]').click();
    await fill(page, 'body', 'Hello! Are you still planning a trip with KMC?'); await save(page);
    await expect(first).toContainText('In review'); await expect(first).toContainText('still planning a trip with KMC');
    await expect(first.locator('[data-lt="new:0:en"]')).toHaveCount(0);
    expect(meta.list[2].name).toBe('lv_kmc_new_1_en');
    for (const [w, h] of [[1280, 900], [390, 844]]) {
      await page.setViewportSize({ width: w, height: h });
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
      if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/lib-${w}.png`, fullPage: true });
    }
  } finally { globalThis.fetch = real; }
});

test('another skin → back to the dashboard', async ({ page }) => {
  await page.addInitScript(() => { localStorage.setItem('lv_session', 't'); localStorage.setItem('lv_me_email', 'owner@kmc.example'); });
  await page.route('**/*', route => {
    const url = route.request().url();
    if (url.startsWith('file://')) return url.includes('dashboard.html') ? route.fulfill({ body: '<html><body>dash</body></html>', contentType: 'text/html' }) : route.continue();
    if (url.endsWith('/session/me')) return route.fulfill({ json: { client_id: '9', client: client({ custom_dashboard: '' }), email: OWNER } });
    return route.fulfill({ json: {} });
  });
  await page.goto(pageUrl);
  await expect(page).toHaveURL(/dashboard\.html$/);
});

test('lead panel message cards: Send sits in its own row, equal columns, long text wraps, no sideways scroll', async ({ page }) => {
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    // Overdue follow-up for Nikhil so he shows on Follow-ups & Dues.
    await boot(page, { hash: 'followups', query: width <= 700 ? '?app=1' : '', leadPatch: { 31: { TravelStatus: 'follow_up_pending', TravelFollowUpAt: '2026-01-01', TravelStatusAt: now } } });
    // One long unbroken Malayalam string (the manual has no spaces between words).
    await page.evaluate(() => {
      const s = window.KMC_LIBRARY.find(x => x.stage === 'follow_up_pending');
      s.drips[0] = { ...s.drips[0], ml: 'നമസ്കാരം'.repeat(60) };
    });
    await page.locator('#page-followups [data-lead="31"]').first().click();
    const drips = page.locator('.drawer .drip');
    await expect(drips.first()).toBeVisible();
    const n = await drips.count();
    expect(n).toBeGreaterThan(0);
    for (let i = 0; i < n; i++) {
      const tx = drips.nth(i).locator('.tx');
      await expect(tx).toHaveCount(2);
      const boxes = [];
      for (let j = 0; j < 2; j++) {
        const t = tx.nth(j);
        const btn = await t.locator('.tx-h a.btn.wa').boundingBox();
        const txt = await t.locator('.txt').boundingBox();
        expect(btn, 'Send button present').not.toBeNull();
        expect(btn.y + btn.height).toBeLessThanOrEqual(txt.y + 0.5); // above the text, never over it
        boxes.push(await t.boundingBox());
      }
      if (width > 900) {
        expect(Math.abs(boxes[0].width - boxes[1].width)).toBeLessThan(2);
        expect(Math.abs(boxes[0].y - boxes[1].y)).toBeLessThan(2);
      } else {
        expect(Math.abs(boxes[0].x - boxes[1].x)).toBeLessThan(2); // stacked
        expect(boxes[1].y).toBeGreaterThan(boxes[0].y);
      }
    }
    const overflow = await page.evaluate(() => {
      const b = document.querySelector('.drawer-b');
      return { drawer: b.scrollWidth - b.clientWidth, doc: document.documentElement.scrollWidth - document.documentElement.clientWidth };
    });
    expect(overflow.drawer).toBeLessThanOrEqual(0);
    expect(overflow.doc).toBeLessThanOrEqual(0);
    await page.screenshot({ path: `/tmp/claude-0/s/232903085969/scratchpad/drip-${width}.png` });
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await page.goto('about:blank');
  }
});

test('pipeline: "Booking Closed" is now "Confirmed"; an account with the old name is asked to update', async ({ page }) => {
  const old = JSON.stringify({ travelStages: [
    'new', 'not_reachable', 'c_qualified', 'follow_up_pending', 'quote_sent', 'payment_pending', 'booking_closed', 'c_pax_details', 'c_balance_pending', 'c_repeat_referral', 'lost',
  ].map(key => ({ key, label: key === 'booking_closed' ? 'Booking Closed' : '' })) });
  const { clientState } = await boot(page, { hash: 'pipeline', clientExtra: { flow_json: old } });
  await expect(page.locator('[data-col="booking_closed"] .col-h')).toContainText('Confirmed');
  await expect(page.locator('#page-pipeline')).not.toContainText('Booking Closed');
  // The saved names are out of date → the install prompt shows again and saves the new name.
  page.once('dialog', d => d.accept());
  await page.locator('#page-pipeline [data-act="installStages"]').click();
  await expect.poll(() => JSON.parse(clientState.flow_json).travelStages.find(s => s.key === 'booking_closed')?.label).toBe('Confirmed');
  await expect(page.locator('#page-pipeline .notice')).toHaveCount(0);
});

test('pipeline: an admin deletes a contact; others see no delete button', async ({ page }) => {
  const db = sqliteD1();
  const { leads, calls } = await boot(page, { hash: 'pipeline', db });
  await page.locator('[data-lead="31"]').first().click();
  await page.locator('.drawer [data-dellead]').click();
  await expect(page.locator('.modal')).toContainText('Nikhil Varma');
  await page.locator('.modal [data-yes]').click();
  await expect(page.locator('.overlay')).toHaveCount(0);
  expect(calls.some(c => c.m === 'DELETE' && c.body?.Id === 31)).toBe(true);
  expect(leads.find(l => l.Id === 31)).toBeUndefined();
  await expect(page.locator('#page-pipeline [data-lead="31"]')).toHaveCount(0);
  await expect(page.locator('#page-pipeline [data-lead="32"]')).toHaveCount(1);

  await page.unrouteAll({ behavior: 'ignoreErrors' }); await page.goto('about:blank');
  await boot(page, { hash: 'pipeline', me: COORD, db });
  await page.locator('#page-pipeline [data-lead="33"]').first().getByText('Old Customer').click();
  await expect(page.locator('.drawer')).toBeVisible();
  await expect(page.locator('.drawer [data-dellead]')).toHaveCount(0);
});

test('phone: the embedded Inbox ends above the bottom bar (chat box visible); the bar steps aside for the keyboard', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await boot(page, { query: '?app=1' });
  // Registered after boot's catch-all, so it wins: a stand-in Inbox with its chat box at the bottom.
  await page.route('**/chats.html*', r => r.fulfill({ contentType: 'text/html', body: '<html><body style="margin:0;height:100vh;display:flex;flex-direction:column"><div style="flex:1"></div><textarea id="composer" style="height:44px">x</textarea></body></html>' }));
  await page.locator('#bottomNav [data-page="inbox"]').click();
  const frame = page.locator('#frames iframe.on');
  await expect(frame).toBeVisible();
  const f = await frame.boundingBox(), bar = await page.locator('#bottomNav').boundingBox();
  expect(f.y + f.height).toBeLessThanOrEqual(bar.y + 1);
  // The composer inside the frame is fully above the bar.
  const c = await page.frameLocator('#frames iframe.on').locator('#composer').boundingBox();
  expect(c.y + c.height).toBeLessThanOrEqual(bar.y + 1);
  // Keyboard up (viewport much shorter): the bar hides and the frame takes the full height.
  await page.setViewportSize({ width: 390, height: 480 });
  await expect(page.locator('body')).toHaveClass(/kb-open/);
  await expect(page.locator('#bottomNav')).toBeHidden();
  const f2 = await frame.boundingBox();
  expect(Math.round(f2.y + f2.height)).toBe(480);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('body')).not.toHaveClass(/kb-open/);
  await expect(page.locator('#bottomNav')).toBeVisible();
});

test('phone: KMC opens the general phone app; ?app=1 (its More → KMC) opens KMC with a back button', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route('**/m.html*', r => r.fulfill({ contentType: 'text/html', body: '<html><body id="phoneApp">phone app</body></html>' }));
  await page.goto(pageUrl + '#pipeline');
  await expect(page).toHaveURL(/m\.html/);
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await boot(page, { query: '?app=1', hash: 'pipeline' });
  await expect(page.locator('#page-pipeline')).toBeVisible();
  await expect(page.locator('#brand .app-back')).toHaveAttribute('href', 'm.html#more');
});
