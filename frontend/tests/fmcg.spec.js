// FMCG / Food & Beverages skin (frontend/fmcg.html + fmcg.js), every request mocked. The order flow
// itself is covered by cloudflare-worker/ecom-fmcg*.test.js.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const file = f => 'file://' + path.resolve(__dirname, '../' + f);
const WORKER = 'https://leadvyne-api-proxy.leadvyne.workers.dev', OWNER = 'owner@shop.example', STAFF = 'riya@shop.example';
const at = h => new Date(Date.now() - h * 36e5).toISOString();
const order = (id, stage, x = {}) => ({ order_row_id: id, order_no: 'ORD-' + id, phone: '9198765432' + id, lead_id: id, name: 'Asha ' + id, items: '2x Biriyani Masala 200g', lines: [{ row: 2, qty: 2 }], details: { address: 'Rose villa, Kollam', pincode: '691001' }, total: 650, currency: 'INR', stage, pay: '', pay_ref: '', pay_note: '', pay_image: '', placed_at: at(id / 10), source: 'chat', courier: '', tracking: '', track_url: '', ...x });
function data(o = {}) {
  return { ok: true, full: true, me: OWNER, products_ok: true, image_read: true, bot_off: false, whatsapp: true, brand: 'Our Store',
    config: { enabled: true, lang: 'ml', shipping_fee: 50, free_above: 0, upi_id: 'shop@okicici', upi_name: 'Our Store', qr_key: 'fmcgqr/7/abcdef123456.png', cod: false, remind: true, remind_minutes: 60, delivery_days: 7, bulk_from: 25, addon: true, review_link: '', recipe_url: '', delivery_info: '', about: '', payment_info: '', messages: {}, tpl: {}, reorder: false, ...o.config },
    default_messages: { ml: { welcome: 'നമസ്കാരം! {brand}', paid: 'നന്ദി 🙏' }, en: { welcome: 'Welcome to {brand}', paid: 'Thank you' } },
    orders: [order(10, 'order_placed', { pay: 'check', pay_amount: 300, pay_ref: '412345678901', pay_note: 'The screenshot shows less than the order.', pay_image: 'https://pics.example/1.png' }), order(11, 'payment_done', { pay: 'claimed', pay_ref: 'R11' }), order(12, 'payment_done', { pay: 'ok', name: 'Binu <img src=x onerror=window.xss=1>' }), order(13, 'shipped', { courier: 'DTDC', tracking: 'M12345678', shipped_at: at(30) }), order(14, 'review_requested', { delivered_at: at(20) }), order(15, 'order_placed'), order(16, 'order_placed', { cancelled_at: at(1) })],
    chats: [{ phone: '919800000001', lead_id: 5, name: 'Chitra', step: 'qty', reminded: 1, lines: [{ row: 1, qty: 0 }], updated_at: at(1) }, { phone: '919800000002', lead_id: 6, name: 'Devi', step: '', needs_at: at(0.2), needs_why: 'Asked something the bot does not know', needs_text: 'Kuwait-ൽ delivery undo?', updated_at: at(0.2), lines: [] }],
    products: [{ id: 1, name: 'Biriyani Masala', size: '100g', price: 150, currency: 'INR', stock: 40, status: 'active' }, { id: 2, name: 'Biriyani Masala', size: '200g', price: 300, currency: 'INR', stock: 3, status: 'active' }, { id: 3, name: 'Mandi Masala', size: '100g', price: 150, currency: 'INR', stock: 0, status: 'active' }], ...o.top };
}
async function boot(page, o = {}) {
  const calls = [], errors = [], store = data(o), me = o.me || OWNER;
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ me }) => { localStorage.setItem('lv_session', 't'); localStorage.setItem('lv_me_email', me); }, { me });
  await page.route('**/*', async route => {
    const req = route.request(), u = req.url();
    if (u.startsWith('file://')) return /fmcg\.(html|js)|dashboard-skins\.js|twa\.js|lv-impersonate\.js/.test(u) ? route.continue() : route.fulfill({ contentType: 'text/html', body: '<!DOCTYPE html><body>embedded</body>' });
    if (u.includes('/fmcg/qr/') || u.startsWith('https://pics.example')) return route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"><rect width="200" height="200" fill="#ddd"/></svg>' });
    if (!u.startsWith(WORKER)) return route.abort();
    const p = u.slice(WORKER.length), raw = req.postData(); let body = null; try { body = raw && JSON.parse(raw); } catch (e) { body = raw; }
    calls.push({ m: req.method(), p, body });
    if (p === '/session/me') return route.fulfill({ json: { client_id: '7', email: me, client: { Id: 7, client_name: 'Our Store', industry: 'ecommerce', authentik_email: OWNER, team_emails: STAFF, team_names: '{}', team_permissions: JSON.stringify({ [STAFF]: { role: 'staff' } }), custom_dashboard: 'fmcg', ...o.client } } });
    if (p === '/fmcg/data') return route.fulfill({ json: store });
    if (p === '/fmcg/templates') return route.fulfill({ json: { ok: true, templates: [{ name: 'order_delivered_check_ml', lang: 'ml', status: 'APPROVED' }, { name: 'old_one', lang: 'en', status: 'PENDING' }] } });
    if (p === '/fmcg/config') { if (o.refuse) return route.fulfill({ status: 400, json: { error: 'The UPI ID does not look right.' } }); store.config = { ...store.config, ...body.config }; return route.fulfill({ json: { ok: true, config: store.config, warnings: ['Add your Google review link.'] } }); }
    if (p === '/fmcg/qr') { store.config = { ...store.config, qr_key: 'fmcgqr/7/newnewnew123.png' }; return route.fulfill({ json: { ok: true, config: store.config } }); }
    if (p === '/fmcg/order') { const x = store.orders.find(r => r.order_row_id === body.id); if (body.action === 'ship') Object.assign(x, { stage: 'shipped', tracking: body.tracking }); if (body.action === 'pay_ok') Object.assign(x, { stage: 'payment_done', pay: 'ok' }); return route.fulfill({ json: { ok: true, told: 'whatsapp' } }); }
    return route.fulfill({ json: { ok: true } });
  });
  await page.goto(file('fmcg.html') + (o.hash || ''));
  return { calls, errors };
}
const ready = page => expect(page.locator('#page-dashboard .kpis')).toBeVisible();

test('home: money, what needs a person, payments to check, ready to ship', async ({ page }) => {
  const { errors, calls } = await boot(page); await ready(page);
  const h = page.locator('#page-dashboard'), k = h.locator('.kpi');
  await expect(k.filter({ hasText: 'Sales' })).toContainText('₹2,600');                 // 4 paid; unpaid and cancelled are left out
  await expect(k.filter({ hasText: 'Payments to check' })).toContainText('2'); await expect(k.filter({ hasText: 'To ship' })).toContainText('2');
  await expect(h).toContainText('Kuwait-ൽ delivery undo?'); await expect(h).toContainText('Out of stock');
  await h.locator('.work', { hasText: 'Kuwait' }).getByRole('button', { name: 'Done' }).click();
  await expect(h).toContainText('No customer is waiting for a person.'); expect(calls.find(c => c.p === '/fmcg/done').body).toEqual({ phone: '919800000002' });
  expect(await page.evaluate(() => window.xss)).toBeUndefined(); expect(errors).toEqual([]);
});

test('payment check: screenshot, the difference, then received', async ({ page }) => {
  const { calls } = await boot(page); await ready(page);
  await page.locator('.work', { hasText: 'ORD-10' }).getByRole('button', { name: 'Check' }).click();
  const m = page.locator('.modal'); await expect(m.locator('img.shot')).toBeVisible(); await expect(m).toContainText('The screenshot shows ₹300, the order is ₹650');
  await m.getByRole('button', { name: 'Payment received' }).click(); await expect(m).toHaveCount(0);
  expect(calls.find(c => c.p === '/fmcg/order').body).toMatchObject({ id: 10, action: 'pay_ok' });
});

test('orders board: six stages, ship with tracking, search', async ({ page }) => {
  const { calls } = await boot(page); await ready(page); await page.click('#sideNav [data-page="board"]');
  const b = page.locator('#page-board'); await expect(b.locator('.col')).toHaveCount(6);
  for (const [s, t] of [['new', 'Chitra'], ['order_placed', 'Asha 15'], ['payment_done', 'Binu'], ['shipped', 'M12345678'], ['review_requested', 'Asha 14']]) await expect(b.locator(`[data-stage="${s}"]`)).toContainText(t);
  await expect(b).not.toContainText('Asha 16');
  await b.locator('.kc', { hasText: 'Binu' }).getByRole('button', { name: 'Mark shipped' }).click();
  await page.fill('#s_courier', 'DTDC'); await page.fill('#s_track', 'X99'); await page.locator('.modal').getByRole('button', { name: 'Mark shipped' }).click();
  await expect(b.locator('[data-stage="shipped"]')).toContainText('Binu'); expect(calls.find(c => c.p === '/fmcg/order').body).toEqual({ id: 12, action: 'ship', courier: 'DTDC', tracking: 'X99', url: '', tell: true });
  await page.fill('#q', 'X99'); await expect(b.locator('.kc')).toHaveCount(1);
});

test('chat opens in the Inbox inside the page; products open the existing page', async ({ page }) => {
  await boot(page); await ready(page); await page.locator('.work', { hasText: 'Kuwait' }).getByRole('button', { name: 'Open chat' }).click();
  await expect(page.locator('#frames iframe.on')).toHaveAttribute('src', /chats\.html.*skin=commerce/); await expect(page.locator('#pageTitle')).toHaveText('Inbox');
  await page.locator('aside').hover(); await page.click('#sideNav [data-page="products"]'); await expect(page.locator('#frames iframe.on')).toHaveAttribute('src', /ecom\.html.*tab=products/);
});

test('settings: saved together; a QR upload keeps what is being typed; a refused save says why', async ({ page }) => {
  const { calls } = await boot(page, { hash: '#settings' }); const s = page.locator('#page-settings');
  await s.locator('#f_shipping_fee').fill('60'); await s.locator('#f_review_link').fill('https://g.page/r/x/review');
  await page.setInputFiles('#qrFile', { name: 'qr.png', mimeType: 'image/png', buffer: Buffer.from([0x89, 0x50]) });
  await expect(s.locator('.qr-box img')).toHaveAttribute('src', /fmcg\/qr\/7\/newnewnew123\.png/); await expect(s.locator('#f_shipping_fee')).toHaveValue('60');
  await expect(s.locator('[data-t="delivery_check"] option')).toHaveCount(2);                // approved ones only, plus "Not chosen"
  await s.locator('[data-t="delivery_check"]').selectOption('order_delivered_check_ml|ml');
  await s.getByText('Change the messages').click(); await s.locator('#m_paid').fill('Thanks {name}'); await expect(s.locator('#saveMsg')).toHaveText('Not saved yet');
  await s.getByRole('button', { name: 'Save settings' }).click(); await expect(page.locator('.modal')).toContainText('Add your Google review link');
  const c = calls.find(x => x.p === '/fmcg/config').body.config; expect(c).toMatchObject({ shipping_fee: 60, review_link: 'https://g.page/r/x/review', qr_key: 'fmcgqr/7/newnewnew123.png', tpl: { delivery_check: { name: 'order_delivered_check_ml', lang: 'ml' } }, messages: { paid: 'Thanks {name}' } });
});
test('settings: refused save keeps the form', async ({ page }) => {
  await boot(page, { hash: '#settings', refuse: true }); await page.fill('#f_upi_id', 'wrong'); await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.locator('.toast.err')).toContainText('UPI ID does not look right'); await expect(page.locator('#f_upi_id')).toHaveValue('wrong');
});

test('not set up yet: the list of what is left; staff cannot open the settings', async ({ page }) => {
  await boot(page, { config: { enabled: false, qr_key: '', upi_id: '' } }); await expect(page.locator('#page-dashboard')).toContainText('Set up your WhatsApp order flow'); await expect(page.locator('.checks')).toContainText('Add your payment QR');
});
test('staff: no settings', async ({ page }) => {
  await boot(page, { me: STAFF, hash: '#settings' }); await ready(page); await expect(page.locator('#sideNav [data-page="settings"]')).toHaveCount(0);
});
test('another skin: back to the dashboard', async ({ page }) => { await boot(page, { client: { custom_dashboard: '' } }); await expect(page).toHaveURL(/dashboard\.html/); });

test('phone: no sideways scroll on any page', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 740 }); await boot(page); await ready(page);
  for (const p of ['dashboard', 'board', 'customers', 'stock', 'settings']) {
    await page.click('#btnMore'); await page.click(`#moreBody [data-page="${p}"]`); await expect(page.locator('#page-' + p)).toBeVisible();
    expect(await page.evaluate(() => document.getElementById('content').scrollWidth - document.getElementById('content').clientWidth), p).toBeLessThanOrEqual(1);
  }
});

test('website order page shows the amount and the QR after ordering', async ({ page }) => {
  await page.route('**/*', async route => {
    const u = route.request().url(); if (u.startsWith('file://')) return route.continue();
    if (u.includes('/fmcg/qr/')) return route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg"/>' });
    if (u.includes('/ecom/public/client')) return route.fulfill({ json: { client_name: 'Our Store' } });
    if (u.includes('/ecom/public/products')) return route.fulfill({ json: { products: [{ Id: 1, sku: 'B200', name: 'Biriyani Masala 200g', price: 300, currency: 'INR', stock: 5 }], list: [{ Id: 1, sku: 'B200', name: 'Biriyani Masala 200g', price: 300, currency: 'INR', stock: 5 }] } });
    return route.abort();
  });
  await page.goto(file('order.html') + '?client_id=7&sku=B200');
  const html = await page.evaluate(() => payBox({ order_no: 'ORD-1', total: 350, currency: 'INR', upi_id: 'shop@okicici', upi_name: 'Our Store', qr: '/fmcg/qr/7/a.png', sent: true }));
  expect(html).toContain('₹350'); expect(html).toContain('/fmcg/qr/7/a.png'); expect(html).toContain('pa=shop%40okicici'); expect(html).toContain('on WhatsApp too');
});

/* ── Phones ── the real chats.html inside the page */
const iso = m => new Date(Date.now() - m * 60000).toISOString();
const conv = (id, name, phone) => ({ lead_id: id, client_id: 7, channel: 'whatsapp', name, phone, conv_id: String(500 + id), inbox_id: '9', status: 'open', handover: 'No', assignee_email: '', priority: 0, labels: '', labels_key: ',', pinned: 0, unread_count: 0, last_read_at: iso(9999), last_message_id: id, last_message_at: iso(id), last_message_preview: 'hello ' + id, last_message_dir: 'in', last_sender: 'customer', last_customer_at: iso(id), synced: 1, updated_at: iso(60) });
async function phoneBoot(page, o = {}) {
  await page.setViewportSize({ width: 390, height: 800 }); const r = await boot(page, o);
  const rows = [conv(10, 'Asha 10', '919876543210'), conv(12, 'Binu', '919876543212'), conv(6, 'Devi', '919800000002')].map(r => o.stage ? { ...r, stage: o.stage } : r);
  await page.route(u => u.protocol === 'file:' && /(\/chats\.html|\.js|\.css)$/.test(u.pathname), route => route.continue());
  await page.route(u => u.href.startsWith(WORKER) && /\/chats\/v2\//.test(u.pathname), route => { const u = new URL(route.request().url()), p = u.pathname;
    if (p.endsWith('/bootstrap')) return route.fulfill({ json: { version: 'v1', me: { email: OWNER, staff: false }, agents: [], labels: [], inboxes: [], canned: [], settings: {}, views: [], macros: [] } });
    if (p.endsWith('/counts')) return route.fulfill({ json: { all: 3, unread: 0, unread_by_channel: { whatsapp: 0, instagram: 0 } } });
    if (p.endsWith('/list')) return route.fulfill({ json: { rows: u.searchParams.get('updated_since') !== null ? [] : rows, cursor: null } });
    if (p.endsWith('/thread')) return route.fulfill({ json: { messages: [{ id: 1, role: 'user', content: 'Payment done', ts: iso(5) }], has_more: false, conversation: rows.find(r => String(r.lead_id) === u.searchParams.get('lead_id')) || rows[0] } });
    return route.fulfill({ json: {} }); });
  await ready(page); return r;
}
test('phone orders: starts on what waits, one stage at a time, tap or swipe, a card opens the order', async ({ page }) => {
  const { calls, errors } = await phoneBoot(page); await page.click('#bottomNav [data-page="board"]');
  const b = page.locator('#page-board'); await expect(b.locator('.kc')).toHaveCount(3); await expect(b.locator('.chip.active')).toContainText('To do');
  await expect(page.locator('#bottomNav [data-page="board"] .bdg')).toHaveText('3');
  await b.locator('.chip', { hasText: 'Shipped' }).click(); await expect(b.locator('.kc')).toHaveCount(1); await expect(b.locator('.kc')).toContainText('M12345678');
  await page.evaluate(() => { const el = document.querySelector('#page-board .mlist'), t = (x, y) => new Touch({ identifier: 1, target: el, clientX: x, clientY: y }); el.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, touches: [t(100, 300)], changedTouches: [t(100, 300)] })); el.dispatchEvent(new TouchEvent('touchend', { bubbles: true, touches: [], changedTouches: [t(260, 305)] })); });
  await expect(b.locator('.chip.active')).toContainText('Payment Done');
  await b.locator('.kc', { hasText: 'Binu' }).locator('.it').first().click(); await expect(page.locator('.modal')).toContainText('Rose villa, Kollam');
  await page.goBack(); await expect(page.locator('.modal')).toHaveCount(0); await expect(b).toBeVisible();                       // Back closes the window, not the page
  await b.locator('.kc', { hasText: 'Binu' }).getByRole('button', { name: 'Mark shipped' }).click(); await expect(page.locator('.addr')).toContainText('PIN 691001');
  await page.locator('.modal').getByRole('button', { name: 'Mark shipped' }).click(); await expect(b.locator('.kc', { hasText: 'Binu' })).toHaveCount(0); expect(calls.find(c => c.p === '/fmcg/order').body.action).toBe('ship');
  const small = await page.evaluate(() => [...document.querySelectorAll('#page-board button, #bottomNav button')].filter(x => x.offsetParent && x.getBoundingClientRect().height < 42).map(x => x.textContent)); expect(small).toEqual([]);
  expect(errors).toEqual([]);
});
test('phone chat: full screen, its order on top, Back returns to the orders', async ({ page }) => {
  await phoneBoot(page); await page.click('#bottomNav [data-page="board"]');
  await page.locator('#page-board .kc', { hasText: 'Asha 10' }).getByRole('button', { name: 'Open chat' }).click();
  const f = page.frameLocator('#frames iframe.on'); await expect(f.locator('#main.open')).toContainText('Payment done'); await expect(page.locator('#bottomNav')).toBeHidden(); await expect(page.locator('header.top')).toBeHidden();
  const box = await f.locator('textarea#msg, #msg').first().boundingBox(); expect(box.y + box.height).toBeGreaterThan(700); expect(box.y + box.height).toBeLessThanOrEqual(800);
  await expect(page.locator('#chatBar')).toContainText('₹650'); await page.locator('#chatBar').getByRole('button', { name: 'Check payment' }).click(); await page.locator('.modal').getByRole('button', { name: 'Payment received' }).click();
  await expect(page.locator('#chatBar')).toContainText('Mark shipped');
  await page.goBack(); await expect(page.locator('#page-board')).toBeVisible(); await expect(page.locator('#bottomNav')).toBeVisible();
  await page.click('#bottomNav [data-page="inbox"]'); await expect(f.locator('#list .contact')).toHaveCount(3); await expect(page.locator('#bottomNav')).toBeVisible();   // the list, not the last chat
  await f.locator('#list .contact', { hasText: 'Devi' }).click(); await expect(page.locator('body')).toHaveClass(/thread-open/); await expect(page.locator('#chatBar')).toBeHidden();
  await f.locator('.back').first().click(); await expect(page.locator('body')).not.toHaveClass(/thread-open/); await expect(f.locator('#list .contact')).toHaveCount(3);
});

test('General settings: only the settings, without the store workspace menu or an empty bar; our colour', async ({ page }) => {
  const SITE = 'https://app.leadvyne.test', types = { html: 'text/html', js: 'text/javascript', css: 'text/css' };
  await page.setViewportSize({ width: 1440, height: 860 }); await boot(page);
  await page.route(SITE + '/**', route => { const f = new URL(route.request().url()).pathname.slice(1), ext = f.split('.').pop(); return types[ext] && f !== 'sw.js' ? route.fulfill({ path: path.resolve(__dirname, '..', f), contentType: types[ext] }) : route.fulfill({ status: 404, body: '' }); });
  await page.goto(SITE + '/fmcg.html#gensettings');
  const f = page.frameLocator('#frames iframe.on'); await expect(f.locator('#pageSettings .s-nav')).toBeVisible({ timeout: 15000 });
  await expect(f.locator('#commerceSide:visible')).toHaveCount(0); await expect(f.locator('html')).not.toHaveClass(/cv-mode/);
  expect((await f.locator('#pageSettings .s-nav').boundingBox()).y).toBeLessThan(90);                     // right under our header (62px)
  expect(await f.locator('html').evaluate(h => getComputedStyle(h).getPropertyValue('--accent').trim())).toBe('#C2410C');
  expect(await f.locator('#pageSettings .save-btn:visible').first().evaluate(b => getComputedStyle(b).backgroundImage)).toBe('none');
  const rgb = 'rgb(194, 65, 12)'; await page.evaluate(() => go('orders'));                       // the store pages and Chats too
  await expect(f.locator('.save-btn', { hasText: 'Confirmed order' })).toHaveCSS('background-color', rgb);
  await expect(f.locator('.save-btn.sec', { hasText: 'Add Order' })).not.toHaveCSS('background-color', rgb);
  await page.evaluate(() => go('inbox')); await expect(f.locator('.empty-main')).toHaveCSS('border-bottom-color', rgb);
});

test('inbox on a computer: opening a chat hides the folders; the left edge or ☰ brings them back', async ({ page }) => {
  await phoneBoot(page, { fold: true }); await page.setViewportSize({ width: 1440, height: 860 }); await page.evaluate(() => go('inbox'));
  const f = page.frameLocator('#frames iframe.on'), dir = f.locator('#cmFolders'), box = async s => f.locator(s).evaluate(e => { const r = e.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.right)]; });
  await expect(dir).toBeVisible(); await f.locator('#list .contact', { hasText: 'Devi' }).click();
  await expect(dir).toBeHidden(); expect((await box('#sidebar'))[0]).toBe(0);                     // the list moves to the edge, the chat gets the room
  await page.mouse.move(64 + 4, 400); await expect(dir).toBeVisible(); await page.mouse.move(64 + 120, 300); await page.waitForTimeout(400); await expect(dir).toBeVisible();
  await page.mouse.move(900, 400); await expect(dir).toBeHidden();
  await f.locator('#cmListHead .fold').hover(); await expect(dir).toBeVisible(); await dir.locator('.fd', { hasText: 'Unread' }).click(); await expect(dir.locator('.fd.on')).toContainText('Unread');
  await page.mouse.move(900, 400); await expect(dir).toBeHidden();
  await page.evaluate(() => tell('chats', { source: 'lv-dashboard', close: true })); await expect(dir).toBeVisible();      // no chat open: the folders stay
});

test('inbox of an account without a saved chat flow: rows show initials, last message and time, and a chat opens with its messages', async ({ page }) => {
  for (const c of [{}, { custom_dashboard: '', industry: 'general' }]) {                                             // the FMCG inbox, then the plain inbox every other client has
    const { errors } = await phoneBoot(page, { stage: 'contacted', client: { flow_json: null } }); await page.setViewportSize({ width: 1440, height: 860 });
    let f;
    if (c.industry) { await page.goto(file('chats.html') + '?client=7&token=t'); f = page; } else { await page.evaluate(() => go('inbox')); f = page.frameLocator('#frames iframe.on'); }
    const row = f.locator('#list .contact', { hasText: 'Asha 10' });
    await expect(row.locator('.avatar')).toHaveText(/^A/); await expect(row.locator('.preview')).toContainText('hello'); await expect(row.locator('.time')).not.toBeEmpty();
    await row.click(); await expect(f.locator('#thread')).toContainText('Payment done'); await expect(f.locator('#botPill')).toHaveCount(1); expect(errors).toEqual([]);
  }
});
test('inbox in a small window: the same inbox with the folders tucked away, not two rows of filters', async ({ page }) => {
  await phoneBoot(page); await page.setViewportSize({ width: 1000, height: 700 }); await page.evaluate(() => go('inbox'));
  const f = page.frameLocator('#frames iframe.on'), dir = f.locator('#cmFolders');
  await expect(f.locator('#cmListHead')).toBeVisible(); await expect(f.locator('#filters')).toBeHidden(); await expect(f.locator('#cmRow')).toBeHidden(); await expect(dir).toBeHidden();
  await f.locator('#cmListHead .fold').click(); await expect(dir).toBeVisible(); await dir.locator('.fd', { hasText: 'All' }).first().click(); await page.mouse.move(900, 400); await expect(dir).toBeHidden();
  await f.locator('#list .contact', { hasText: 'Devi' }).click(); await expect(f.locator('#main.open')).toBeVisible(); await expect(f.locator('#infoPanel')).toBeHidden();       // the chat keeps its room
  expect((await f.locator('#main').boundingBox()).width).toBeGreaterThan(560);
  for (const w of [1000, 860]) { await page.setViewportSize({ width: w, height: 700 }); expect(await f.locator('#cmListHead').evaluate(h => h.scrollWidth <= h.clientWidth && [...h.querySelectorAll('.seg button')].every(b => b.getBoundingClientRect().right <= b.parentElement.getBoundingClientRect().right + 1))).toBe(true); }
});
