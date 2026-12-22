// Ecom → Orders: confirmed orders (blank, from a predicted order, from a lead) and what they report.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const file = (f) => 'file://' + path.resolve(__dirname, '../' + f);
const WORKER = 'https://leadvyne-api-proxy.leadvyne.workers.dev';
const now = new Date().toISOString();
const ORDERS = [
  { Id: 1, order_id: 'ORD-1', customer_name: 'Binu', customer_phone: '919800000002', order_date: '2026-10-15', CreatedAt: now, items: 'Jhabla', total: 500, status: 'draft', notes: 'Order intent detected in WhatsApp chat — not completed yet. Updated automatically as the customer shares details.\nGift wrap' },
  { Id: 2, order_id: 'ORD-2', customer_name: 'Dev', customer_phone: '919811111111', order_date: '2026-10-14', items: 'Cap', total: 300, status: 'received' },
];
const PREDICTED = {
  ok: true,
  orders: [{ order_row_id: 1, order_id: 'ORD-1', name: 'Binu', phone: '919800000002', items: 'Jhabla', total: 500, currency: 'INR', at: now, lead_id: 42, reason: 'Started ordering in chat' }],
  leads: [{ lead_id: 41, name: 'Asha', phone: '919876543210', stage: 'interested', score: 'Hot', total: 0, currency: '', at: now, reason: 'Hot lead' }],
  confirms: [{ order_row_id: 2, lead_id: null, meta: { status: 'sent' }, review: { status: 'failed', detail: 'No chat' } }],
  setup: { meta: true, review_link: true, review_template: false, review_delay_hours: 72 },
};
async function boot(page, { query = '&token=tok', setup = PREDICTED.setup } = {}) {
  const sent = [];
  await page.route('**/*', (route) => {
    const req = route.request(), url = req.url();
    if (url.startsWith('file://')) return route.continue();
    if (!url.startsWith(WORKER)) return route.abort();
    const p = new URL(url).pathname;
    if (p === '/ecom/client') return route.fulfill({ json: { Id: 7, ecom_table_ids: '{"orders":"tbl"}' } });
    if (p === '/ecom/orders' && req.method() === 'GET') return route.fulfill({ json: { list: ORDERS } });
    if (p === '/ecom/orders/predicted') return route.fulfill({ json: { ...PREDICTED, setup } });
    if (p === '/ecom/orders/lead-search') return route.fulfill({ json: { leads: [{ lead_id: 41, name: 'Asha <b>', phone: '919876543210', stage: 'interested' }] } });
    if (p === '/ecom/orders/confirm') { sent.push(JSON.parse(req.postData())); return route.fulfill({ json: { ok: true, Id: 1, order_id: 'ORD-9', lead_id: 41, meta: { status: 'sent' }, review: { status: 'pending', due_at: now } } }); }
    return route.fulfill({ json: { list: [] } });
  });
  await page.goto(file('ecom.html') + '?client=7' + query, { waitUntil: 'domcontentloaded' });
  return sent;
}

test('a predicted order opens filled in and is confirmed with Meta and a review request', async ({ page }) => {
  const sent = await boot(page);
  await page.evaluate(() => showTab('orders'));
  await expect(page.locator('#predictedCount')).toHaveText('2');
  await page.locator('#predictedTbody tr', { hasText: 'Binu' }).getByRole('button').click();
  await expect(page.locator('#orderModalTitle')).toHaveText('Confirm order #ORD-1');
  await expect(page.locator('#omLeadPicked')).toContainText('Binu');
  await expect(page.locator('#omItems')).toHaveValue('Jhabla');
  await expect(page.locator('#omNotes')).toHaveValue('Gift wrap');
  await expect(page.locator('#omStatus')).toHaveValue('received');
  await page.locator('#omSaveBtn').click();
  await expect(page.locator('#ordersSyncMsg')).toContainText('purchase reported to Meta');
  expect(sent[0]).toMatchObject({ Id: 1, lead_id: 42, total: 500, status: 'received', report_meta: true, mark_won: false, review: { send: true, delay_hours: 72 } });
});

test('a blank confirmed order: pick a lead by search', async ({ page }) => {
  const sent = await boot(page);
  await page.evaluate(() => showTab('orders'));
  await expect(page.locator('#predictedCount')).toHaveText('2');
  await page.getByRole('button', { name: '✅ Confirmed order' }).click();
  await page.locator('#omLeadSearch').fill('ash');
  await page.locator('#omLeadResults button').click();
  await expect(page.locator('#omCustomerPhone')).toHaveValue('919876543210');
  await page.locator('#omSaveBtn').click();
  await expect(page.locator('#orderModalMsg')).toContainText('Enter the order total');
  await page.locator('#omTotal').fill('1499');
  await page.locator('#ocReview').uncheck();
  await page.locator('#omSaveBtn').click();
  await expect.poll(() => sent.length).toBe(1);
  expect(sent[0]).toMatchObject({ lead_id: 41, total: 1499, review: { send: false } });
  expect(sent[0].Id).toBeUndefined();
});

test('opened from a lead; plain Add Order afterwards is unchanged', async ({ page }) => {
  await boot(page, { query: '&token=tok&embed=1&tab=orders&action=confirm&clead=41&cname=Asha&cphone=919876543210&ctotal=900', setup: { meta: false, review_link: false, review_delay_hours: 72 } });
  await expect(page.locator('#orderModalTitle')).toHaveText('Confirmed order');
  await expect(page.locator('#omLeadPicked')).toContainText('Asha');
  await expect(page.locator('#omTotal')).toHaveValue('900');
  await expect(page.locator('#ocMeta')).toBeDisabled();
  await expect(page.locator('#ocReview')).toBeDisabled();
  await page.evaluate(() => { closeOrderModal(); openAddOrderModal(); });
  await expect(page.locator('#omConfirmBox')).toBeHidden();
  await expect(page.locator('#omSaveBtn')).toHaveText('Save Order');
});

test('the orders list shows what was reported, and only unconfirmed orders offer ✅', async ({ page }) => {
  await boot(page);
  await page.evaluate(() => showTab('orders'));
  const row = (t) => page.locator('#ordersTbody tr', { hasText: t });
  await expect(row('ORD-2').locator('.oc-state')).toContainText('Meta ✓');
  await expect(row('ORD-2').locator('.oc-state .bad')).toContainText('Review ✕');
  await expect(row('ORD-1').getByTitle(/Confirm this order/)).toBeVisible();
  await expect(row('ORD-2').getByTitle(/Confirm this order/)).toHaveCount(0);
});

test('dashboard: a lead has Confirm order for ecommerce accounts only, and it opens the store screen', async ({ page }) => {
  await page.route('**/*', (route) => (route.request().url().startsWith('file://') ? route.continue() : route.abort()));
  await page.goto(file('dashboard.html'), { waitUntil: 'domcontentloaded' });
  const open = (industry) => page.evaluate((industry) => {
    document.getElementById('app').classList.add('show');
    document.getElementById('gate')?.style.setProperty('display', 'none');
    clientId = '7'; clientRecord = { industry };
    allLeads = [{ Id: 41, Name: 'Asha', Phone: '919876543210', Stage: 'new', Score: 'Hot', DealValue: '1,499', ConvHistory: '[]', Date: new Date().toISOString() }];
    openDetail(41);
  }, industry);
  await open('healthcare');
  await expect(page.locator('#detailConfirmOrder')).toHaveCount(0);
  await open('ecommerce');
  await page.locator('#detailConfirmOrder').click();
  const src = await page.locator('#ecommerceFrame').getAttribute('src');
  expect(src).toContain('action=confirm');
  expect(src).toContain('clead=41');
  expect(src).toContain('ctotal=1499');
});
