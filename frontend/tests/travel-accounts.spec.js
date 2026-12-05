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

test('Trip Accounts: not a travel agency → clear message', async ({ page }) => {
  await backend(page, { ta_enabled: 'No' });
  await page.goto(PAGE('boss@x.com'), { waitUntil: 'domcontentloaded' });
  await expect(page.locator('.tk-state')).toContainText('only for travel-agency accounts');
});
