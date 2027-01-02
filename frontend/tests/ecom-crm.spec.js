// Ecom CRM skin (frontend/ecom-crm.html + ecom-crm.js), every request mocked. The money of each order
// comes worked out by the Worker (cloudflare-worker/ecom-crm.test.js covers that part).
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pageUrl = 'file://' + path.resolve(__dirname, '../ecom-crm.html');
const WORKER = 'https://leadvyne-api-proxy.leadvyne.workers.dev';
const OWNER = 'owner@shop.example', STAFF = 'riya@shop.example';
const day = n => { const d = new Date(Date.now() - n * 864e5); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const client = (extra = {}) => ({ Id: 7, client_name: 'Tiny Threads', industry: 'ecommerce', ecom_enabled: 'Yes', authentik_email: OWNER, team_emails: STAFF, team_names: JSON.stringify({ [STAFF]: 'Riya' }),
  team_permissions: '{}', deal_currency: 'INR', bot_config: JSON.stringify({ ecom_communication_style: 'baby_care' }), accounting_enabled: 'Yes', custom_dashboard: 'ecom-crm', ...extra });
const mon = (state, net, cost, x = {}) => ({ state, cod: /cod/.test(state), paid: state === 'paid', net, refund: 0, product_cost: cost, ship_cost: 0, pack_cost: 0, fee: 0, cost, profit: net - cost, cost_missing: [], paid_at: '', courier: '', delivered_at: '', return_kind: '', returned_at: '', return_reason: '', restocked: false, set: {}, ...x });
function storeData(full = true) {
  return { ok: true, full, me: OWNER, accounting: true,
    orders: [
      { Id: 11, order_id: 'A-11', customer_name: 'Asha', customer_phone: '919876543210', items: '2x Princess Set (Pink)', total: 2400, currency: 'INR', status: 'delivered', payment_method: 'COD', order_date: day(0), taken_by: STAFF, money: mon('cod_due', 2400, 1000, { delivered_at: day(0), courier: 'DTDC' }) },
      { Id: 12, order_id: 'A-12', customer_name: 'Binu <img src=x onerror=window.xss=1>', customer_phone: '919800000002', items: '1x Baby Set', total: 800, currency: 'INR', status: 'received', payment_method: 'UPI', order_date: day(0), money: mon('unpaid', 800, 0, { cost_missing: ['Baby Set'] }) },
      { Id: 13, order_id: 'A-13', customer_name: 'Chitra', customer_phone: '919800000003', items: '1x Baby Set', total: 800, currency: 'INR', status: 'draft', order_date: day(3), money: mon('draft', 0, 0) },
      { Id: 14, order_id: 'A-14', customer_name: 'Asha', customer_phone: '+91 98765 43210', items: '1x Baby Set', total: 5000, currency: 'INR', status: 'delivered', order_date: day(100), money: mon('paid', 5000, 2000) },
      { Id: 15, order_id: 'A-15', customer_name: 'Esha', customer_phone: '919800000005', items: '1x Baby Set', total: 800, currency: 'INR', status: 'delivered', order_date: day(100), money: mon('paid', 800, 300) },
    ],
    products: [{ Id: 1, name: 'Princess Set', price: 1200, stock: 2, status: 'active', age_group: '0-3 months', fabric_type: 'Interlock', cost: 500 }, { Id: 2, name: 'Baby Set', price: 800, stock: 40, status: 'active', cost: null }],
    customers: [], expenses: full ? [{ id: 1, expense_date: day(0), category: 'Advertising — Meta Ads', vendor: 'Meta', amount: 300, currency: 'INR' }, { id: 2, expense_date: day(0), category: 'Stock purchase', amount: 9000, currency: 'INR' }] : [],
    config: { ship_cost: 0, pack_cost: 0, cod_fee: 0, gateway_pct: 0, vip_spend: 5000, inactive_days: 60, books_on: false, books_from: '', tax_rate: 0 } };
}
async function boot(page, { me = OWNER, clientExtra = {}, url = pageUrl, full = true } = {}) {
  const calls = [], errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ me }) => { localStorage.setItem('lv_session', 't'); localStorage.setItem('lv_me_email', me); localStorage.setItem('ecrm_period', 'today'); }, { me });
  await page.route('**/*', async route => {
    const req = route.request(), u = req.url();
    if (u.startsWith('file://')) return /ecom-crm(-dial|-inbox)?\.(html|js)|dashboard-skins\.js|twa\.js|lv-impersonate\.js/.test(u) ? route.continue() : route.fulfill({ contentType: 'text/html', body: '<!DOCTYPE html><body>embedded</body>' });
    if (!u.startsWith(WORKER)) return route.abort();
    const p = u.slice(WORKER.length), body = req.postData() ? JSON.parse(req.postData()) : null;
    calls.push({ m: req.method(), p, body });
    if (p === '/session/me') return route.fulfill({ json: { client_id: '7', client: client(clientExtra), email: me } });
    if (p === '/ecom-crm/data') return route.fulfill({ json: storeData(full) });
    if (p.startsWith('/ecom-crm/babies')) return route.fulfill({ json: { babies: [{ phone_key: '9876543210', babyName: 'Aira', gender: 'girl', ageMonths: 4, age_at: day(0) }, { phone_key: '9800000005', babyName: 'Isla', ageMonths: 7, age_at: day(0) }], cursor: '' } });
    if (p === '/ecom-crm/cod/settle') return route.fulfill({ json: { ok: true, settled: 1, skipped: [], total: 2400 } });
    if (p.startsWith('/nocodb/api/v2/meta/')) return route.fulfill({ json: { columns: ['Id', 'Name', 'Phone', 'Owner', 'Date', 'LastMsgAt', 'Stage', 'Score'].map(title => ({ title })) } });
    if (p.startsWith('/nocodb/')) return route.fulfill({ json: { list: [{ Id: 41, Name: 'Asha', Phone: '919876543210', Owner: STAFF, Date: day(0), LastMsgAt: day(0) }, { Id: 42, Name: 'Devi', Phone: '919800000004', Owner: '', Date: day(0), LastMsgAt: day(0), Score: 'Hot' }] } });
    return route.fulfill({ json: { ok: true } });
  });
  await page.goto(url);
  return { calls, errors };
}
const ready = page => expect(page.locator('#page-dashboard .kpis')).toBeVisible();

test('dashboard: sales, profit without double-counted stock, COD, safe names', async ({ page }) => {
  const { errors } = await boot(page); await ready(page);
  const k = page.locator('#page-dashboard .kpi');
  await expect(k.filter({ hasText: 'Sales' }).first()).toContainText('₹3,200');
  await expect(k.filter({ hasText: 'Profit' })).toContainText('₹1,900');            // 3200 − 1000 − 300 ads; the ₹9,000 stock bill is not taken off again
  await expect(k.filter({ hasText: 'COD to collect' })).toContainText('₹2,400');
  await expect(page.locator('#page-dashboard')).toContainText('Ages selling most');
  expect(await page.evaluate(() => window.xss)).toBeUndefined();
  expect(errors).toEqual([]);
});

test('customers: orders of one phone are one customer; saving keeps the baby details', async ({ page }) => {
  const { calls } = await boot(page); await ready(page);
  await page.click('#sideNav [data-page="customers"]');
  const row = page.locator('#page-customers tr', { hasText: 'Asha' });
  await expect(row).toHaveCount(1); await expect(row).toContainText('₹7,400'); await expect(row).toContainText('VIP'); await expect(row).toContainText('Aira, 4 months old');
  await row.click();
  await expect(page.locator('#dBaby')).toHaveValue('Aira');
  await page.fill('#dNote', 'Likes pink'); await page.click('#btnDrSave');
  await expect(page.locator('#drawer')).not.toHaveClass(/show/);
  const c = calls.find(x => x.p === '/ecom-crm/customer').body;
  expect(c.note).toBe('Likes pink'); expect(c.baby).toMatchObject({ name: 'Aira', gender: 'Girl' });
});

test('pipeline: chats without an order and orders by status; moving asks first', async ({ page }) => {
  await page.setViewportSize({ width: 1900, height: 900 });
  const { calls } = await boot(page); await ready(page);
  await page.click('#sideNav [data-page="pipeline"]');
  await expect(page.locator('.col[data-stage="interested"]')).toContainText('Devi');
  await expect(page.locator('.col[data-stage="draft"]')).toContainText('Chitra');
  await expect(page.locator('.col[data-stage="confirmed"]')).toContainText('Binu');
  page.once('dialog', d => d.accept());
  await page.locator('[data-drag="12"]').dragTo(page.locator('.col[data-stage="processing"] .col-b'));
  await expect.poll(() => calls.find(c => c.m === 'PATCH' && c.p === '/ecom/orders')?.body).toEqual({ client_id: '7', Id: 12, status: 'processing' });
});

test('money: settle COD, record a return, product cost and expenses', async ({ page }) => {
  const { calls } = await boot(page); await ready(page);
  await page.click('#sideNav [data-page="money"]');
  await page.click('[data-act="mtab"][data-v="cod"]');
  await page.check('.codx[value="11"]'); await expect(page.locator('#codSum')).toContainText('₹2,400');
  await page.click('[data-act="settle"]');
  await expect.poll(() => calls.find(c => c.p === '/ecom-crm/cod/settle')?.body.ids).toEqual([11]);
  await page.click('.chip[data-act="mtab"][data-v="orders"]');
  await page.locator('#page-money tr[data-v="12"]').click();
  await page.selectOption('#m_ret', 'returned'); await page.fill('#m_refund', '300'); await page.click('[data-act="msave"]');
  await expect.poll(() => calls.find(c => c.p === '/ecom-crm/order')?.body).toMatchObject({ id: 12, return_kind: 'returned', refund: '300', product_cost: '' });
  expect(calls.find(c => c.p === '/ecom-crm/order').body.pay_state).toBeUndefined();          // not changed, not sent
  await page.click('.chip[data-act="mtab"][data-v="products"]');
  await page.fill('[data-cost="2"]', '350'); await page.locator('[data-cost="2"]').blur();
  await expect.poll(() => calls.find(c => c.p === '/ecom-crm/cost')?.body).toMatchObject({ product_id: 2, cost: '350' });
});

test('reminders: unfinished order; the inbox is the commerce one and opens that chat', async ({ page }) => {
  await boot(page); await ready(page);
  await page.click('#sideNav [data-page="reorder"]');
  await expect(page.locator('#page-reorder')).toContainText('Chitra');
  await expect(page.locator('#page-reorder')).toContainText('Isla now needs size 6–9 months (last bought at 3–6 months)');
  await page.click('#sideNav [data-page="inbox"]');
  await expect(page.locator('#frames iframe.on')).toHaveAttribute('src', /chats\.html\?.*skin=commerce/);
  await page.click('#btnNewOrder');
  await expect(page.locator('#frames iframe.on')).toHaveAttribute('src', /ecom\.html\?.*shell=commerce.*tab=orders.*action=new/);
  await page.evaluate(() => { window._got = []; window.tell = (key, m) => window._got.push(m); });
  await page.click('#sideNav [data-page="storeset"]');
  expect(await page.evaluate(() => window._got.at(-1))).toMatchObject({ type: 'ecom:goto', tab: 'settings' });
});

test('staff: no profit, money page or account settings', async ({ page }) => {
  await boot(page, { me: STAFF, full: false }); await ready(page);
  await expect(page.locator('#sideNav [data-page="money"]')).toHaveCount(0);
  await expect(page.locator('#sideNav [data-page="settings"]')).toHaveCount(0);
  await expect(page.locator('#sideNav [data-page="gensettings"]')).toHaveCount(0);
  await expect(page.locator('#page-dashboard')).not.toContainText('Profit');
});

test('an account on another skin is sent back to its own dashboard', async ({ page }) => {
  await boot(page, { clientExtra: { custom_dashboard: '' } });
  await page.waitForURL(/dashboard\.html/);
});

test('phone: bottom bar, no sideways scroll', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await boot(page); await ready(page);
  for (const p of ['dashboard', 'customers', 'reorder', 'money', 'settings']) {
    await page.evaluate(x => go(x), p);
    expect(await page.evaluate(() => document.querySelector('#content').scrollWidth - document.querySelector('#content').clientWidth), p).toBeLessThanOrEqual(1);
  }
  await page.click('#btnMore'); await expect(page.locator('#moreBody [data-page="accounting"]')).toBeVisible();
});

test('screenshots', async ({ browser }) => {
  test.skip(!process.env.SHOTS, 'only on request');
  for (const [n, vp] of [['pc', { width: 1360, height: 900 }], ['phone', { width: 390, height: 844 }]]) {
    const page = await browser.newPage({ viewport: vp, deviceScaleFactor: 2 });
    await boot(page); await ready(page); await page.waitForTimeout(500);
    for (const p of ['dashboard', 'customers', 'pipeline', 'money']) { await page.evaluate(x => go(x), p); await page.screenshot({ path: `${process.env.SHOTS}/${n}-${p}.png` }); }
    await page.evaluate(() => openCustomer('9876543210')); await page.waitForTimeout(400); await page.screenshot({ path: `${process.env.SHOTS}/${n}-customer.png` });
    await page.close();
  }
});
