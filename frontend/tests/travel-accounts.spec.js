// 💼 Trip Accounts (travel-accounts.html). The /travel-acc/* calls are answered by the real worker handler
// (cloudflare-worker/travel-accounts-routes.js) on an in-memory SQLite database.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sqliteD1 } from '../../cloudflare-worker/umrah-test-env.js';
import { handleTravelAccounts } from '../../cloudflare-worker/travel-accounts-routes.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WORKER = 'https://leadvyne-api-proxy.leadvyne.workers.dev';
const PAGE = who => 'file://' + path.resolve(__dirname, '../travel-accounts.html') + `?client=7&token=${who}&embed=1`;
const day = n => { const t = new Date(); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };

async function backend(page, clientExtra = {}) {
  const client = { Id: 7, client_name: 'Al Test Tours', ta_enabled: 'Yes', deal_currency: 'QAR', authentik_email: 'boss@x.com', ta_table_ids: JSON.stringify({ bookings: 'tb' }), ...clientExtra };
  const trips = [
    { Id: 11, client_name: 'Ahmed Ali', client_phone: '55501111', package_name: 'Turkey 6 nights', departure_date: day(20), status: 'confirmed', assigned_to: 'sales@x.com', pax: 2, sell_price: 5000, cost_price: 3800 },
    { Id: 12, client_name: 'Sara Khan', client_phone: '55502222', package_name: 'Dubai flights', departure_date: day(-5), status: 'completed', pax: 1 },
  ];
  const env = { DB: sqliteD1() };
  const deps = {
    requireSession: async req => { const t = (req.headers.get('Authorization') || '').slice(7); return t ? { cid: '7', email: t } : null; },
    getClient: async () => client,
    json: (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'Content-Type': 'application/json' } }),
    nccLatest: async (e, cid, prefix) => prefix.includes('/tb/') ? { text: JSON.stringify({ list: trips }) } : null,
    waSend: async () => 'wamid.1',
  };
  // On the whole context, so a second page (another user) shares the same server.
  await page.context().addInitScript(() => { window.TK_UNDO_MS = 80; });
  await page.context().route('**/*', async route => {
    const req = route.request(), url = req.url();
    if (url.startsWith('file://')) return route.continue();
    if (!url.startsWith(WORKER)) return route.abort();
    const res = await handleTravelAccounts(new Request(url, { method: req.method(), headers: req.headers(), body: ['GET', 'HEAD'].includes(req.method()) ? undefined : req.postDataBuffer() }), env, deps);
    return route.fulfill({ status: res.status, headers: Object.fromEntries(res.headers), body: Buffer.from(await res.arrayBuffer()) });
  });
  return { client, env };
}

test('Trip Accounts: sale from the quote, agent flight, receipt, profit, supplier, reports', async ({ page }) => {
  await backend(page);
  await page.goto(PAGE('boss@x.com'), { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#tabs')).toContainText('Overview');
  await expect(page.locator('#tabs')).toContainText('Settings');
  // Trips: none recorded yet → empty screen with one action.
  await page.click('#tabs >> text=Trips');
  await expect(page.locator('#app')).toContainText('Turkey 6 nights');   // quote estimate shows (grey)
  await page.locator('#tripsTable tbody tr', { hasText: 'Ahmed Ali' }).click();
  await expect(page.locator('#modal .mh h3')).toContainText('Ahmed Ali');
  await page.click('text=Use the quoted prices');
  await expect(page.locator('#modal')).toContainText('Estimated cost');
  // Agent-mode flight: 1200 sale, 1100 cost.
  await page.click('#addSeg button:has-text("Sale")');
  await page.selectOption('#aProd', 'flight'); await page.selectOption('#aMode', 'agent');
  await page.fill('#aAmt', '1200'); await page.click('#aGo');
  await expect(page.locator('#modal')).toContainText('6,200');
  await page.click('#addSeg button:has-text("Supplier cost")');
  await page.selectOption('#aProd', 'flight'); await page.selectOption('#aMode', 'agent');
  await page.fill('#aSup', 'Qatar Airways'); await page.fill('#aAmt', '1100'); await page.fill('#aDue', day(3)); await page.click('#aGo');
  await expect(page.locator('#modal .grid')).toContainText('QAR 1,300');   // profit
  // Receipt.
  await page.click('#addSeg button:has-text("Receipt")');
  await page.fill('#aAmt', '2000'); await page.click('#aGo');
  await expect(page.locator('#modal')).toContainText('TR-00001');
  await expect(page.locator('#modal .grid')).toContainText('QAR 4,200');   // balance due
  // Cancel the receipt (reason, then Undo window) — it stays on record, crossed out.
  page.once('dialog', d => d.accept('Entered twice'));
  await page.click('#modal tr:has-text("TR-00001") button[aria-label="Cancel"]');
  await expect(page.locator('#modal tr.off')).toContainText('TR-00001');
  await expect(page.locator('#modal .grid')).toContainText('QAR 6,200');
  await page.click('#modal .mh button:has-text("✕")');
  // Overview: supplier due this week.
  await page.click('#tabs >> text=Overview');
  await expect(page.locator('#app')).toContainText('Qatar Airways');
  // Suppliers → pay.
  await page.click('#tabs >> text=Suppliers');
  await page.locator('tr', { hasText: 'Qatar Airways' }).click();
  await page.fill('#pAmt', '1100'); await page.click('text=Record payment');
  await expect(page.locator('#modal')).toContainText('QAR 0');
  await page.click('#modal .mh button:has-text("✕")');
  // Reports: Trip P&L and Profit by product.
  await page.click('#tabs >> text=Reports');
  await expect(page.locator('#app')).toContainText('Ahmed Ali');
  await expect(page.locator('#app tfoot')).toContainText('1,300');
  await page.selectOption('#app select >> nth=0', 'profit_by');
  await page.selectOption('#app select >> nth=1', 'product');
  await expect(page.locator('#app tbody')).toContainText('flight');
  const dl = page.waitForEvent('download');
  await page.click('text=Export CSV');
  expect((await dl).suggestedFilename()).toMatch(/^profit_by-.*\.csv$/);
});

test('Trip Accounts: sales role, discount approval, day close, month end, settings hidden', async ({ page, context }) => {
  await backend(page);
  await page.goto(PAGE('sales@x.com'), { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#tabs')).toContainText('Approvals');
  await expect(page.locator('#tabs')).not.toContainText('Settings');
  await expect(page.locator('#tabs')).not.toContainText('Reports');
  await page.click('#tabs >> text=Trips');
  await page.check('text=All trips');
  await page.locator('#tripsTable tbody tr', { hasText: 'Sara Khan' }).click();
  await expect(page.locator('#addSeg')).not.toContainText('Supplier cost');   // sales can't add costs
  await page.fill('#aList', '1000'); await page.fill('#aAmt', '800'); await page.click('#aGo');
  await expect(page.locator('#modal')).toContainText('waiting approval');
  // Manager approves.
  const boss = await context.newPage();
  await boss.goto(PAGE('boss@x.com'), { waitUntil: 'domcontentloaded' });
  await expect(boss.locator('#tabs .n')).toHaveText('1');
  await boss.click('#tabs >> text=Approvals');
  await boss.click('button:has-text("Approve")');
  await expect(boss.locator('#app')).toContainText('Nothing waiting');
  // Day close with a short count.
  await boss.click('#tabs >> text=Trips');
  await boss.locator('#tripsTable tbody tr', { hasText: 'Sara Khan' }).click();
  await boss.click('#addSeg button:has-text("Receipt")');
  await boss.fill('#aAmt', '300'); await boss.click('#aGo');
  await expect(boss.locator('#modal')).toContainText('TR-00001');
  await boss.click('#modal .mh button:has-text("✕")');
  await boss.click('#tabs >> text=Cash book');
  await expect(boss.locator('#app')).toContainText('TR-00001');
  await boss.fill('.dcIn[data-m="Cash"]', '290'); await boss.click('button:has-text("Close the day")');
  await expect(boss.locator('#app')).toContainText('-10');
  // Month end: checklist + pack.
  await boss.click('#tabs >> text=Month end');
  await expect(boss.locator('#app')).toContainText('Every day with cash takings has a day close');
  await boss.click('text=Open the pack');
  await expect(boss.locator('#app')).toContainText('Month-end pack');
  // Settings: VAT + books.
  await boss.click('#tabs >> text=Settings');
  await boss.selectOption('#stVatOn', 'full'); await boss.fill('#stVat', '5');
  await boss.click('text=Save settings');
  await expect(boss.locator('.tk-toast')).toContainText('Saved');
});

test('Trip Accounts pro: plan, credit, bill check, agents, expenses, blocks, new reports, settings', async ({ page }) => {
  await backend(page);
  await page.goto(PAGE('boss@x.com'), { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#tabs')).toContainText('Agents');
  await expect(page.locator('#tabs')).toContainText('Expenses');
  // Settings: minimum margin + commission.
  await page.click('#tabs >> text=Settings');
  await page.fill('#stMinM', '30'); await page.check('#stComm'); await page.fill('#stCommP', '10');
  await page.click('text=Save settings');
  await expect(page.locator('.tk-toast')).toContainText('Saved');
  // Trip: quote prices (24% margin) → below-minimum warning; payment plan.
  await page.click('#tabs >> text=Trips');
  await page.locator('#tripsTable tbody tr', { hasText: 'Ahmed Ali' }).click();
  await page.click('text=Use the quoted prices');
  await expect(page.locator('#modal')).toContainText('below your minimum of 30%');
  await page.click('text=Set up instalments');
  await page.click('text=Split the balance in 3 monthly');
  await page.click('text=Save plan');
  await expect(page.locator('#modal')).toContainText('Payment plan');
  await expect(page.locator('#modal')).toContainText('1,666.67');
  // Supplier bill 5% over the expected cost → flagged.
  const answers = ['3990', 'INV-77'];
  const onDialog = d => d.accept(answers.shift()); page.on('dialog', onDialog);
  await page.locator('#modal button[aria-label="Supplier bill"]').first().click();
  await expect(page.locator('#modal')).toContainText('≠ expected');
  page.off('dialog', onDialog);
  await page.click('#modal .mh button:has-text("✕")');
  // Agent.
  await page.click('#tabs >> text=Agents');
  await page.click('text=+ Add agent');
  await page.fill('#gName', 'Doha Partners'); await page.fill('#gLimit', '5000'); await page.click('#modal button:has-text("Save")');
  await expect(page.locator('#app')).toContainText('Doha Partners');
  // Expense.
  await page.click('#tabs >> text=Expenses');
  await page.selectOption('#xCat', 'rent'); await page.fill('#xAmt', '2500'); await page.fill('#xPayee', 'Landlord'); await page.click('#xGo');
  await expect(page.locator('#app tbody')).toContainText('TEX-00001');
  // Block on the suppliers page.
  await page.click('#tabs >> text=Suppliers');
  await page.click('text=+ Block');
  await page.fill('#bName', 'Ramadan block'); await page.fill('#bSup', 'Makkah Hotel'); await page.fill('#bUnits', '10'); await page.fill('#bCost', '400');
  await page.click('#modal button:has-text("Save")');
  await expect(page.locator('#app')).toContainText('Ramadan block');
  // Reports: net by branch, ageing, BSP upload.
  await page.click('#tabs >> text=Reports');
  await page.selectOption('#app select >> nth=0', 'branch_net');
  await expect(page.locator('#app tfoot')).toContainText('2,500');
  await page.selectOption('#app select >> nth=0', 'ageing');
  await expect(page.locator('#app')).toContainText('Not due yet');
  await page.selectOption('#app select >> nth=0', 'bsp');
  await page.setInputFiles('#bspIn', { name: 'bsp.csv', mimeType: 'text/csv', buffer: Buffer.from('Ticket,Amount\n1572400000009,500\n') });
  await page.click('button:has-text("Import")');
  await expect(page.locator('#app')).toContainText('not in our trips');
  await page.selectOption('#app select >> nth=0', 'year_end');
  await expect(page.locator('#app')).toContainText('Net profit');
});

test('Trip Accounts: not a travel agency → clear message', async ({ page }) => {
  await backend(page, { ta_enabled: 'No' });
  await page.goto(PAGE('boss@x.com'), { waitUntil: 'domcontentloaded' });
  await expect(page.locator('.tk-state')).toContainText('only for travel-agency accounts');
});

test('Trip Accounts: 💬 From chats — a payment in WhatsApp waits, then is approved onto the trip', async ({ page }) => {
  const { env } = await backend(page);
  const raw = env.DB.raw;
  raw.exec(`CREATE TABLE lead_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, lead_id INTEGER NOT NULL, client_id INTEGER NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL DEFAULT '', attachment TEXT NOT NULL DEFAULT '{}', ts TEXT NOT NULL, sender_type TEXT NOT NULL DEFAULT '')`);
  raw.exec(`CREATE TABLE conversations (lead_id INTEGER PRIMARY KEY, client_id INTEGER NOT NULL, name TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '', last_message_at TEXT NOT NULL)`);
  const ts = day(-1) + 'T09:00:00.000Z';
  raw.prepare(`INSERT INTO conversations VALUES (1, 7, 'Ahmed Ali', '97455501111', ?)`).run(ts);
  raw.prepare(`INSERT INTO lead_messages (lead_id, client_id, role, content, ts) VALUES (1, 7, 'user', 'I have transferred 1,500 QAR ref FT55821', ?)`).run(ts);
  raw.prepare(`INSERT INTO lead_messages (lead_id, client_id, role, content, ts) VALUES (1, 7, 'user', 'What time is the flight?', ?)`).run(day(-1) + 'T09:05:00.000Z');
  await page.goto(PAGE('boss@x.com'), { waitUntil: 'domcontentloaded' });
  await page.click('#tabs >> text=From chats');
  const row = page.locator('#app tr[data-chat]');
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('transferred 1,500');
  await expect(row).toContainText('Turkey 6 nights');
  await expect(row).toContainText('1,500');
  // Nothing recorded until approved.
  expect(raw.prepare(`SELECT COUNT(*) n FROM tf_money`).get().n).toBe(0);
  await row.locator('text=Check & approve').click();
  await expect(page.locator('#cxTrip')).toHaveValue('11');
  await expect(page.locator('#cxAmt')).toHaveValue('1500');
  await expect(page.locator('#cxRef')).toHaveValue('FT55821');
  await page.click('#cxGo');
  await expect(page.locator('#app')).toContainText('Nothing waiting');
  const m = raw.prepare(`SELECT * FROM tf_money`).get();
  expect(m.amount).toBe(1500); expect(m.trip_id).toBe(11); expect(m.ref).toBe('FT55821');
  // The trip shows the money.
  await page.selectOption('#app select', 'approved');
  await expect(page.locator('#app')).toContainText('approved');
  // Books of accounts are on by default.
  await page.click('#tabs >> text=Settings');
  await expect(page.locator('#stLedger')).toBeChecked();
  await expect(page.locator('#app')).toContainText('Set up on');
});

test('Trip Accounts: 📤 invoice / receipt PDF from my own WhatsApp (share sheet, or download + chat)', async ({ page }) => {
  await backend(page);
  // A phone: the share sheet takes files. Keep what was shared.
  await page.addInitScript(() => {
    window.__shared = [];
    navigator.canShare = d => !!d?.files?.length;
    navigator.share = async d => { const f = d.files[0]; window.__shared.push({ name: f.name, type: f.type, text: d.text, body: new TextDecoder('latin1').decode(await f.arrayBuffer()) }); };
  });
  await page.goto(PAGE('boss@x.com'), { waitUntil: 'domcontentloaded' });
  await page.click('#tabs >> text=Trips');
  await page.locator('#tripsTable tbody tr', { hasText: 'Ahmed Ali' }).click();
  await page.click('text=Use the quoted prices');
  await page.click('#modal button:has-text("Invoice PDF → WhatsApp")');
  await expect.poll(() => page.evaluate(() => window.__shared.length)).toBe(1);
  const inv = await page.evaluate(() => window.__shared[0]);
  expect(inv.type).toBe('application/pdf'); expect(inv.name).toBe('Invoice-TINV-00001.pdf');
  expect(inv.body.startsWith('%PDF')).toBe(true);
  expect(inv.body).toContain('Invoice TINV-00001'); expect(inv.body).toContain('Ahmed Ali'); expect(inv.body).toContain('Balance due');
  expect(inv.text).toContain('TINV-00001');
  // Receipt row → its PDF.
  await page.click('#addSeg button:has-text("Receipt")'); await page.fill('#aAmt', '2000'); await page.click('#aGo');
  await page.click('#modal tr:has-text("TR-00001") button[aria-label="Receipt PDF to WhatsApp"]');
  await expect.poll(() => page.evaluate(() => window.__shared.length)).toBe(2);
  const rc = await page.evaluate(() => window.__shared[1]);
  expect(rc.body).toContain('Receipt TR-00001'); expect(rc.text).toContain('TR-00001');
});

test('Trip Accounts: 📤 PDF on a computer — downloads, then the customer chat opens', async ({ page }) => {
  await backend(page);
  await page.addInitScript(() => { navigator.canShare = () => false; });
  await page.goto(PAGE('boss@x.com'), { waitUntil: 'domcontentloaded' });
  await page.click('#tabs >> text=Trips');
  await page.locator('#tripsTable tbody tr', { hasText: 'Ahmed Ali' }).click();
  await page.click('text=Use the quoted prices');
  const dl = page.waitForEvent('download');
  await page.click('#modal button:has-text("Invoice PDF → WhatsApp")');
  expect((await dl).suggestedFilename()).toBe('Invoice-TINV-00001.pdf');
  await expect(page.locator('.tk-msg')).toContainText('Attach the downloaded PDF');
  await expect(page.locator('.tk-msg')).toContainText('Ahmed Ali');
});
