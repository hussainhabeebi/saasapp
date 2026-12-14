// 🧭 Finance setup (travel-accounts.html tab=setup): country → currency & year → VAT / GST → chart of accounts.
// The /travel-acc/* calls are answered by the real worker handler on an in-memory SQLite database.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sqliteD1 } from '../../cloudflare-worker/umrah-test-env.js';
import { handleTravelAccounts } from '../../cloudflare-worker/travel-accounts-routes.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WORKER = 'https://leadvyne-api-proxy.leadvyne.workers.dev';
const PAGE = (who, q = '') => 'file://' + path.resolve(__dirname, '../travel-accounts.html') + `?client=7&token=${who}&embed=1${q}`;

async function backend(page) {
  const client = { Id: 7, client_name: 'Al Test Tours', ta_enabled: 'Yes', deal_currency: 'QAR', authentik_email: 'boss@x.com', ta_table_ids: JSON.stringify({ bookings: 'tb' }) };
  const env = { DB: sqliteD1() };
  const deps = {
    requireSession: async req => { const t = (req.headers.get('Authorization') || '').slice(7); return t ? { cid: '7', email: t } : null; },
    getClient: async () => client,
    setClientFields: async (e, cid, f) => { Object.assign(client, f); },
    json: (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'Content-Type': 'application/json' } }),
    nccLatest: async () => ({ text: JSON.stringify({ list: [] }) }),
    waSend: async () => 'wamid.1',
  };
  await page.context().route('**/*', async route => {
    const req = route.request(), url = req.url();
    if (url.startsWith('file://')) return route.continue();
    if (!url.startsWith(WORKER)) return route.abort();
    const res = await handleTravelAccounts(new Request(url, { method: req.method(), headers: req.headers(), body: ['GET', 'HEAD'].includes(req.method()) ? undefined : req.postDataBuffer() }), env, deps);
    return route.fulfill({ status: res.status, headers: Object.fromEntries(res.headers), body: Buffer.from(await res.arrayBuffer()) });
  });
  return { env };
}

test('Finance setup: first visit opens it; India fills GST by line, INR, April year; saved to the books', async ({ page }) => {
  const { env } = await backend(page);
  await page.goto(PAGE('boss@x.com'), { waitUntil: 'domcontentloaded' });
  const app = page.locator('#app');
  await expect(app).toContainText('Set up Finance');
  await expect(page.locator('#suCountries')).toContainText('United Arab Emirates');
  // UAE: AED, 5% on the margin.
  await page.click('[data-country="AE"]');
  await expect(page.locator('#suCur')).toHaveValue('AED');
  await expect(page.locator('#suRate')).toHaveValue('5');
  await expect(page.locator('#suOn')).toHaveValue('margin');
  await expect(app).toContainText('TRN');
  // India: INR, April, GST per line — packages 5% on the full price, air tickets 18% on the commission.
  await page.click('[data-country="IN"]');
  await expect(page.locator('#suCur')).toHaveValue('INR');
  await expect(page.locator('#suFy')).toHaveValue('4');
  await expect(page.locator('#suPer')).toBeChecked();
  await expect(page.locator('[data-surate="package"]')).toHaveValue('5');
  await expect(page.locator('[data-suon="package"]')).toHaveValue('full');
  await expect(page.locator('[data-surate="flight"]')).toHaveValue('18');
  await expect(page.locator('[data-suon="flight"]')).toHaveValue('margin');
  await page.fill('[data-surate="insurance"]', '12'); await page.locator('[data-surate="insurance"]').dispatchEvent('change');
  // A bad GSTIN is caught before saving.
  await page.fill('#suReg', '123'); await page.locator('#suReg').dispatchEvent('change');
  await page.click('[data-coa="simple"]');
  await page.click('#suGo');
  await expect(page.locator('#suErr')).toContainText('15 characters');
  await page.fill('#suReg', '32ABCDE1234F1Z5'); await page.locator('#suReg').dispatchEvent('change');
  await page.click('#suGo');
  await expect(page.locator('#tabs .tab.active')).toContainText('Overview');
  const a = await env.DB.prepare(`SELECT base_currency, fy_start_month, gstin, state_code FROM acc_settings WHERE client_id=7`).first();
  expect({ ...a }).toEqual({ base_currency: 'INR', fy_start_month: 4, gstin: '32ABCDE1234F1Z5', state_code: '32' });
  const st = JSON.parse((await env.DB.prepare(`SELECT data_json FROM tf_settings WHERE client_id=7`).first()).data_json);
  expect(st.tax_rules.insurance).toEqual({ rate: 12, on: 'margin' });
  expect(st.coa).toBe('simple'); expect(st.vat_name).toBe('GST');
  // Settings shows the summary and can run it again; the page does not open setup on its own any more.
  await page.click('#tabs >> text=Settings');
  await expect(page.locator('#stSetup')).toContainText('India');
  await expect(page.locator('#stSetup')).toContainText('INR');
  await page.click('#stSetup >> text=Run setup again');
  await expect(page.locator('[data-country="IN"]')).toHaveClass(/on/);
  await page.reload();
  await expect(page.locator('#tabs .tab.active')).toContainText('Overview');
});

test('Finance setup: staff never see it; Skip lets a manager carry on', async ({ page }) => {
  await backend(page);
  await page.goto(PAGE('sales@x.com'), { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#tabs .tab.active')).toContainText('Overview');
  await expect(page.locator('#tabs')).not.toContainText('Setup');
  await page.goto(PAGE('boss@x.com'), { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#app')).toContainText('Set up Finance');
  await page.click('text=Skip for now');
  await expect(page.locator('#tabs .tab.active')).toContainText('Overview');
});
