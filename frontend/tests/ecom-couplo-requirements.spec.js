// Ecommerce accounts: orders ask for the login, 🧾 Orders in the phone's bottom bar, the Orders
// sheet's automatic status, and 📋 Forms (builder, answers, the public page).
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const file = (f) => 'file://' + path.resolve(__dirname, '../' + f);
const WORKER = 'https://leadvyne-api-proxy.leadvyne.workers.dev';
const tok = (email) => Buffer.from(JSON.stringify({ cid: '7', email })).toString('base64') + '.sig';
const ORDER = { Id: 1, order_id: 'ORD-1', customer_name: 'Asha', customer_phone: '919876543210', order_date: '2026-12-15', items: 'Romper', total: 500, status: 'received' };
const FORM = { id: 3, title: 'Order details', intro: '', thanks: '', active: true, make_order: true, answers: 1, last_at: new Date().toISOString(), url: 'https://app.leadvyne.com/form.html?f=abc123',
  fields: [{ id: 'q1', label: 'Your name', type: 'text', map: 'name', required: true }, { id: 'q2', label: 'WhatsApp', type: 'phone', map: 'phone', required: true }] };

async function ecom(page, { email = 'boss@x.com', tab = 'orders', scope, sheet = false, canEdit = true, forms = [FORM] } = {}) {
  const st = { calls: [], sheet: { auto: true, configured: true, synced_at: '2026-12-01T00:00:00Z', checked_at: new Date().toISOString(), error: '', differs: 2 }, forms };
  await page.route('**/*', (route) => {
    const req = route.request(), url = req.url();
    if (url.startsWith('file://')) return route.continue();
    if (!url.startsWith(WORKER)) return route.abort();
    const u = new URL(url), p = u.pathname, body = req.postData() ? JSON.parse(req.postData()) : null;
    st.calls.push({ p, m: req.method(), body, auth: req.headers().authorization || '' });
    if (p === '/ecom/client') return route.fulfill({ json: { Id: 7, industry: 'ecommerce', ecom_table_ids: '{"orders":"tbl"}', ...(sheet ? { ecom_orders_sheet: 'https://docs.google.com/spreadsheets/d/x', ecom_orders_column_map: '{"map":{"order_id":"Order"},"headers":["Order"]}' } : {}) } });
    if (p === '/ecom/orders' && req.method() === 'GET') return route.fulfill({ json: { list: [ORDER], ...(scope ? { scope } : {}) } });
    if (p === '/ecom/orders/sheet-auto') return route.fulfill({ json: st.sheet });
    if (p === '/ecom/forms/submissions') return route.fulfill({ json: { list: [{ id: 1, form_id: 3, form_title: 'Order details', name: 'Asha <b>', phone: '919876543210', answers: [{ label: 'Size', value: 'M' }], order_no: 'FORM-1', problem: '', created_at: new Date().toISOString() }] } });
    if (p === '/ecom/forms' && req.method() === 'POST') { st.forms = [{ ...FORM, ...body, id: 9 }, ...st.forms]; return route.fulfill({ json: { ok: true, form: st.forms[0] } }); }
    if (p === '/ecom/forms') return route.fulfill({ json: { forms: st.forms, can_edit: canEdit } });
    return route.fulfill({ json: { list: [] } });
  });
  await page.goto(`${file('ecom.html')}?client=7&embed=1&tab=${tab}&token=${tok(email)}`, { waitUntil: 'domcontentloaded' });
  return st;
}

test('orders are asked for with the login; staff are told they see their own', async ({ page }) => {
  const st = await ecom(page, { email: 'riya@x.com', scope: 'assigned' });
  await expect(page.locator('#ordersTbody')).toContainText('ORD-1');
  expect(st.calls.find(c => c.p === '/ecom/orders').auth).toMatch(/^Bearer /);
  await expect(page.locator('#ordersScopeNote')).toContainText('assigned to you');
  await page.evaluate(() => { window.confirm = () => true; return deleteOrder(1, 'ORD-1'); });
  expect(st.calls.find(c => c.m === 'DELETE').auth).toMatch(/^Bearer /);
});

test('the orders kept on the device belong to the person signed in', async ({ page }) => {
  await ecom(page, { email: 'boss@x.com' });
  await expect(page.locator('#ordersTbody')).toContainText('ORD-1');
  expect(await page.evaluate(() => LVEcomCache.get('7', 'orders-page')?.data.length)).toBe(1);
  await page.goto(`${file('ecom.html')}?client=7&embed=1&tab=orders&token=${tok('riya@x.com')}`, { waitUntil: 'commit' });
  await page.waitForFunction(() => window.LVEcomCache);
  const keys = await page.evaluate(() => Object.keys(localStorage).filter(k => k.includes('_orders-page_')));
  expect(keys.some(k => k.endsWith('boss%40x.com'))).toBe(true);
});

test('the Orders sheet: status on Settings, a fresh change reloads the list, a problem shows on Orders', async ({ page }) => {
  const st = await ecom(page, { sheet: true });
  await expect.poll(() => st.calls.some(c => c.p === '/ecom/orders/sheet-auto' && c.auth)).toBe(true);
  await expect(page.locator('#ordSheetAuto')).toContainText('Automatic sync is on');
  await expect(page.locator('#ordSheetAuto')).toContainText('2 existing orders differ');
  const loads = () => st.calls.filter(c => c.p === '/ecom/orders').length;
  const before = loads();
  st.sheet = { ...st.sheet, synced_at: new Date().toISOString(), differs: 0 };
  await page.evaluate(() => ordersSheetCheck());
  await expect.poll(loads).toBeGreaterThan(before);
  st.sheet = { ...st.sheet, error: 'Can\'t read this sheet' };
  await page.evaluate(() => ordersSheetCheck());
  await expect(page.locator('#ordersSheetNote')).toContainText('could not be read');
});

test('Forms: list and answers; build one with a choice question and save it', async ({ page }) => {
  const st = await ecom(page, { tab: 'forms' });
  await expect(page.locator('#tabForms')).toContainText('creates a draft order');
  await expect(page.locator('#efAnswers')).toContainText('Asha <b>');
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT + '/forms.png' });
  await expect(page.locator('#efAnswers')).toContainText('Draft #FORM-1');
  await page.getByRole('button', { name: '＋ Order form' }).click();
  await page.locator('#efTitle').fill('Baby set');
  await page.getByRole('button', { name: '＋ Add question' }).click();
  const last = page.locator('.ef-q').last();
  await last.locator('[data-k=label]').fill('Size');
  await last.locator('[data-k=type]').selectOption('select');
  await page.locator('.ef-q').last().locator('[data-k=options]').fill('S\nM');
  await page.locator('.ef-q').last().getByRole('button', { name: 'Move up' }).click();
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT + '/builder.png' });
  await page.getByRole('button', { name: 'Save form' }).click();
  await expect(page.locator('#efMsg')).toContainText('Saved');
  const sent = st.calls.find(c => c.p === '/ecom/forms' && c.m === 'POST');
  expect(sent.auth).toMatch(/^Bearer /);
  expect(sent.body).toMatchObject({ client_id: '7', title: 'Baby set', make_order: true });
  expect(sent.body.fields.at(-2)).toMatchObject({ label: 'Size', type: 'select', options: ['S', 'M'] });
  await expect(page.locator('#tabForms')).toContainText('Baby set');
});

test('Forms: staff can send a form but not change it', async ({ page }) => {
  await ecom(page, { tab: 'forms', canEdit: false });
  await expect(page.getByRole('button', { name: '🔗 Copy link' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Edit form' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '＋ Order form' })).toHaveCount(0);
});

test.describe('public form page', () => {
  test.use({ viewport: { width: 390, height: 844 } });
  const boot = async (page, reply) => {
    const sent = [];
    await page.route(WORKER + '/**', (route) => {
      if (route.request().method() === 'POST') { sent.push(JSON.parse(route.request().postData())); return route.fulfill(reply(sent.length)); }
      if (route.request().url().endsWith('gone')) return route.fulfill({ status: 404, json: { error: 'x' } });
      return route.fulfill({ json: { store: 'Couplo', title: 'Order <i>', intro: 'Hello', thanks: '', fields: [{ id: 'q1', label: 'Name', type: 'text', required: true }, { id: 'q2', label: 'WhatsApp', type: 'phone', required: true }, { id: 'q3', label: 'Size', type: 'select', options: ['S', 'M'], required: false }] } });
    });
    return sent;
  };
  test('fills in, shows what is missing or refused, and sends once', async ({ page }) => {
    const sent = await boot(page, n => n === 1 ? { status: 400, json: { error: 'Please check the phone number', field: 'q2' } } : { json: { ok: true } });
    await page.goto(file('form.html') + '?f=abc123');
    await expect(page.locator('h1')).toHaveText('Order <i>');
    if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT + '/form.png' });
    await page.getByRole('button', { name: 'Send' }).click();
    await expect(page.locator('.msg')).toContainText('Name');
    await page.locator('#q1').fill('Asha'); await page.locator('#q2').fill('12');
    await page.getByRole('button', { name: 'Send' }).click();
    await expect(page.locator('#q2')).toHaveAttribute('aria-invalid', 'true');
    await page.locator('#q2').fill('919876543210'); await page.locator('#q3').selectOption('M');
    await page.getByRole('button', { name: 'Send' }).click();
    await expect(page.locator('#app')).toContainText('Couplo will message you soon');
    expect(sent[1].answers).toEqual({ q1: 'Asha', q2: '919876543210', q3: 'M' });
    expect(sent[0].key).toBe(sent[1].key);
  });
  test('a closed form says so', async ({ page }) => {
    await boot(page, () => ({ json: {} }));
    await page.goto(file('form.html') + '?f=gone');
    await expect(page.locator('h1')).toHaveText('This form is not open');
  });
});

test.describe('phone: 🧾 Orders in the bottom bar', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
  const app = async (page, client, email = 'boss@x.com') => {
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.protocol === 'file:') return route.continue();
      if (url.pathname.endsWith('/session/me')) return route.fulfill({ json: { email, client: { authentik_email: 'boss@x.com', client_name: 'Couplo', ...client } } });
      if (/\/records$/.test(url.pathname)) return route.fulfill({ json: { list: [] } });
      return route.abort();
    });
    await page.goto(file('m.html'));
    await page.evaluate(() => { localStorage.setItem('lv_cid', '7'); localStorage.setItem('lv_session', 't'); });
    await page.goto(file('m.html'));
  };
  test('ecommerce account: opens the store’s orders', async ({ page }) => {
    await app(page, { industry: 'ecommerce' });
    await expect(page.locator('#nav button:visible')).toHaveText(['Home', 'Chats', 'Leads', 'Orders', 'More']);
    if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT + '/m.png' });
    const nav = page.waitForURL(/dashboard\.html\?full=1&page=cvorders/);
    await page.locator('#navOrders').click();
    await nav;
  });
  test('not for other industries', async ({ page }) => {
    await app(page, { industry: 'travel' });
    await expect(page.locator('#moreList')).toContainText('Reports');
    await expect(page.locator('#navOrders')).toBeHidden();
  });
  test('the dashboard on a phone: same button, opens the store on Orders', async ({ page }) => {
    await page.route('**/*', (route) => route.request().url().startsWith('file://') ? route.continue() : route.request().url().startsWith(WORKER) ? route.fulfill({ json: { list: [], Id: 7 } }) : route.abort());
    await page.goto(file('dashboard.html') + '?full=1', { waitUntil: 'domcontentloaded' });
    await page.evaluate(() => {
      document.getElementById('app').classList.add('show');
      document.getElementById('gate')?.style.setProperty('display', 'none');
      // @ts-ignore
      clientId = 7; clientRecord = { industry: 'ecommerce', ecom_enabled: 'Yes' }; sessionToken = 't'; myEmail = '';
      // @ts-ignore
      updateEcomTabVisibility();
    });
    await page.locator('#bnOrdersTab').click();
    await expect(page.locator('#ecommerceFrame')).toHaveAttribute('src', /embed=1&tab=orders/);
    await expect(page.frameLocator('#ecommerceFrame').locator('#tabOrders')).toBeVisible();
    await expect(page.locator('#bnOrdersTab')).toHaveClass(/active/);
    if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT + '/dash.png' });
  });
  test('not for staff without the store', async ({ page }) => {
    await app(page, { industry: 'ecommerce', team_permissions: JSON.stringify({ 'riya@x.com': { modules: ['leads', 'reports'] } }) }, 'riya@x.com');
    await expect(page.locator('#moreList')).toContainText('Reports');
    await expect(page.locator('#navOrders')).toBeHidden();
  });
});

test('"Push to order" on a lead saves through the Orders route, with the login', async ({ page }) => {
  let sent;
  await page.route('**/*', (route) => {
    const req = route.request(), url = req.url();
    if (url.startsWith('file://')) return route.continue();
    if (!url.startsWith(WORKER)) return route.abort();
    if (url.endsWith('/ecom/orders') && req.method() === 'POST') sent = { body: JSON.parse(req.postData()), auth: req.headers().authorization };
    return route.fulfill({ json: { list: [], Id: 9 } });
  });
  await page.goto(file('dashboard.html') + '?full=1', { waitUntil: 'domcontentloaded' });
  await page.evaluate(async () => {
    // @ts-ignore
    clientId = 7; clientRecord = { industry: 'ecommerce', ecom_enabled: 'Yes', ecom_table_ids: '{"orders":"tbl"}' }; sessionToken = 't'; currentLead = { Id: 1, Name: 'Asha', Phone: '919800000001' };
    // @ts-ignore
    openPushOrderModal(); document.getElementById('poSendLink').checked = false; await submitPushOrder();
  });
  expect(sent.auth).toBe('Bearer t');
  expect(sent.body).toMatchObject({ client_id: 7, customer_phone: '919800000001', status: 'pending' });
});
