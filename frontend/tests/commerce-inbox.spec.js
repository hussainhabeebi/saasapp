// Commerce Inbox: Chats with skin=commerce for store accounts (chats-commerce.js), the links between
// Chats ⇄ Orders ⇄ Store Home (commerce-view.js, ecom.html) and the store data kept on the PC
// (lv-ecom-cache.js) so screens paint before the network answers. Hermetic file:// setup.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const file = p => 'file://' + path.resolve(__dirname, '..', p);
const WORKER = 'https://leadvyne-api-proxy.leadvyne.workers.dev';
const minsAgo = m => new Date(Date.now() - m * 60000).toISOString();
const day = n => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);

const ORDERS = [
  { Id: 1, order_id: 'ORD-1', customer_name: 'Murshid', customer_phone: '919800000001', order_date: day(0), items: '2x Kurta', total: 1200, currency: 'INR', status: 'pending', payment_method: 'COD' },
  { Id: 2, order_id: 'ORD-2', customer_name: 'Asha', customer_phone: '+91 98000 00002', order_date: day(2), items: '1x Saree', total: 2500, currency: 'INR', status: 'shipped', tracking_url: 'https://t.example/2' },
  { Id: 3, order_id: 'ORD-3', customer_name: 'Asha', customer_phone: '919800000002', order_date: day(40), items: '1x Kurta', total: 600, currency: 'INR', status: 'delivered' },
];
const PRODUCTS = [
  { Id: 1, name: 'Kurta', price: 600, currency: 'INR', stock: 3, status: 'active', product_link: 'https://shop.example/kurta' },
  { Id: 2, name: 'Saree', price: 2500, currency: 'INR', stock: 0, status: 'active' },
];
function conv(id, name, phone) {
  return { lead_id: id, client_id: 48, channel: 'whatsapp', name, phone, conv_id: String(500 + id), inbox_id: '9', status: 'open', handover: 'No', assignee_email: '',
    priority: 0, labels: '', labels_key: ',', pinned: 0, unread_count: 0, last_read_at: minsAgo(9999), last_message_id: id, last_message_at: minsAgo(id),
    last_message_preview: `hello ${id}`, last_message_dir: 'in', last_sender: 'customer', last_customer_at: minsAgo(id), synced: 1, updated_at: minsAgo(60) };
}

async function openChats(page, skin = 'commerce') {
  const calls = { orders: 0, products: 0 };
  const rows = [conv(1, 'Murshid', '919800000001'), conv(2, 'Asha', '919800000002'), conv(3, 'Binu', '919800000003')];
  await page.route('**/*', route => {
    const req = route.request(), url = new URL(req.url());
    if (url.protocol === 'file:') return route.continue();
    const p = url.pathname;
    if (p.endsWith('/session/me')) return route.fulfill({ json: { email: 'o@x.test', client: { authentik_email: 'o@x.test' } } });
    if (p.endsWith('/chats/v2/bootstrap')) return route.fulfill({ json: { version: 'v1', me: { email: 'o@x.test', staff: false }, agents: [], labels: [], inboxes: [], canned: [], settings: {}, views: [], macros: [] } });
    if (p.endsWith('/chats/v2/counts')) return route.fulfill({ json: { all: 3, unread: 0, unread_by_channel: { whatsapp: 0, instagram: 0 } } });
    if (p.endsWith('/chats/v2/list')) return route.fulfill({ json: { rows: url.searchParams.get('updated_since') !== null ? [] : rows, cursor: null } });
    if (p.endsWith('/chats/v2/thread')) return route.fulfill({ json: { messages: [{ id: 1, role: 'user', content: 'Hi', ts: minsAgo(5) }], has_more: false, conversation: rows[0] } });
    if (p === '/ecom/orders') { calls.orders++; return route.fulfill({ json: { list: ORDERS } }); }
    if (p === '/ecom/products') { calls.products++; return route.fulfill({ json: { list: PRODUCTS } }); }
    if (p === '/ecom/client') return route.fulfill({ json: { Id: 48, review_link: 'https://g.page/r/review' } });
    return route.fulfill({ json: {} });
  });
  await page.goto(file('chats.html') + `?client=48&token=t${skin ? '&skin=' + skin : ''}`, { waitUntil: 'domcontentloaded' });
  return calls;
}

test.describe('Chats for store accounts (skin=commerce)', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('rows carry the latest order, store filters narrow the list, the chat shows its order', async ({ page }) => {
    await page.setViewportSize({ width: 1000, height: 800 });
    await openChats(page);
    await expect(page.locator('html')).toHaveClass(/skin-c/);
    const murshid = page.locator('#list .contact', { hasText: 'Murshid' });
    await expect(murshid.locator('.lbl.cm')).toHaveText('₹1,200 · New');
    // Asha's newest order (shipped) wins over the older delivered one; the phone format differs.
    await expect(page.locator('#list .contact', { hasText: 'Asha' }).locator('.lbl.cm')).toHaveText('₹2,500 · Shipped');
    await expect(page.locator('#list .contact', { hasText: 'Binu' }).locator('.lbl.cm')).toHaveCount(0);

    await expect(page.locator('#cmRow button[data-f="confirm"]')).toContainText('1');
    await page.locator('#cmRow button[data-f="none"]').click();
    await expect(page.locator('#list .contact .name')).toHaveText(['Binu']);
    await page.locator('#cmRow button[data-f="none"]').click();
    await expect(page.locator('#list .contact')).toHaveCount(3);

    await murshid.click();
    const strip = page.locator('#cmStrip');
    await expect(strip).toContainText('#ORD-1');
    await expect(strip).toContainText('1 order · ₹1,200 lifetime');
    await expect(strip.locator('.stp.cur')).toHaveText('New');
    // COD confirmation and a product fill the reply box — nothing is sent until the agent presses Send.
    await strip.locator('[data-a="cod"]').click();
    await expect(page.locator('#msg')).toHaveValue(/Cash on Delivery order #ORD-1 for ₹1,200/);
    await strip.locator('[data-a="product"]').click();
    await page.locator('#cmPick input').fill('kur');
    await page.locator('#cmPick button', { hasText: 'Kurta' }).click();
    await expect(page.locator('#msg')).toHaveValue(/\*Kurta\* — ₹600\nhttps:\/\/shop\.example\/kurta$/);
  });

  test('PC: four columns — folders, chats, the conversation and the customer', async ({ page }) => {
    await openChats(page);
    await expect(page.locator('html')).toHaveClass(/cm4/);
    const folders = page.locator('#cmFolders');
    await expect(folders).toBeVisible();
    await expect(folders.locator('.fd[data-k="all"]')).toContainText('All');
    await expect(folders.locator('.fd[data-k="mine"]')).toContainText('My inbox');
    await expect(page.locator('#filters')).toBeHidden();
    // Store folders narrow the list like the pills did on smaller screens.
    await expect(folders.locator('.fd[data-s="confirm"]')).toContainText('1');
    await folders.locator('.fd[data-s="none"]').click();
    await expect(page.locator('#list .contact .name')).toHaveText(['Binu']);
    await expect(folders.locator('.fd[data-s="none"]')).toHaveClass(/on/);
    await folders.locator('.fd[data-k="all"]').click();
    await expect(page.locator('#list .contact')).toHaveCount(3);
    // List header: Human / Bot and search.
    const head = page.locator('#cmListHead');
    await head.locator('[data-a="search"]').click();
    await expect(page.locator('#search')).toBeVisible();
    await head.locator('[data-a="human"]').click();
    await expect(page.locator('#cmListHead [data-a="human"]')).toHaveClass(/on/);
    await page.locator('#cmListHead [data-a="human"]').click();

    await page.locator('#list .contact', { hasText: 'Asha' }).click();
    await expect(page.locator('#cmBotBar')).toContainText('The bot is active');
    const info = page.locator('#infoPanel');
    await expect(info).toBeVisible();
    await expect(info.locator('.cm-prof')).toContainText('Asha');
    await expect(info.locator('.cm-ord')).toHaveCount(2);
    await expect(info.locator('.cm-ord').first()).toContainText('#ORD-2');
    // ☰ in the reply box: store actions.
    await page.locator('#cmMenuBtn').click();
    await expect(page.locator('#cmMenu')).toContainText('Template message');
    await page.locator('#cmMenu [data-m="note"]').click();
    await expect(page.locator('#noteMode')).toHaveClass(/active/);
    if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
  });

  test('narrower screens keep the two-column inbox with store filter pills', async ({ page }) => {
    await page.setViewportSize({ width: 1000, height: 800 });
    await openChats(page);
    await expect(page.locator('#cmRow')).toBeVisible();
    await expect(page.locator('#cmFolders')).toBeHidden();
    await expect(page.locator('html')).not.toHaveClass(/cm4/);
  });

  test('store data is kept on the device and painted before the network on the next open', async ({ page }) => {
    await openChats(page);
    await expect(page.locator('#list .contact .lbl.cm').first()).toBeVisible();
    const kept = await page.evaluate(() => window.LVEcomCache.get('48', 'orders')?.data?.length);
    expect(kept).toBe(3);
    // Next open: orders answer slowly — the chips still show from the kept copy.
    await page.unroute('**/*');
    await page.route(/\/ecom\/orders/, () => {});           // never answers
    await openChats(page);
    await expect(page.locator('#list .contact', { hasText: 'Murshid' }).locator('.lbl.cm')).toHaveText('₹1,200 · New');
  });

  test('light on the server: recent orders only, products when the picker opens, a fresh copy is reused', async ({ page }) => {
    const calls = await openChats(page);
    await expect(page.locator('#list .contact .lbl.cm').first()).toBeVisible();
    expect(calls.orders).toBe(1);
    expect(calls.products).toBe(0);
    await page.locator('#list .contact', { hasText: 'Murshid' }).click();
    await page.locator('#cmStrip [data-a="product"]').click();
    await expect(page.locator('#cmPick button', { hasText: 'Kurta' })).toBeVisible();
    expect(calls.products).toBe(1);
    // Opened again within 5 minutes (another tab, a reload): the kept copy is used, nothing is fetched.
    await page.unroute('**/*');
    const again = await openChats(page);
    await expect(page.locator('#list .contact', { hasText: 'Murshid' }).locator('.lbl.cm')).toHaveText('₹1,200 · New');
    await page.waitForTimeout(500);
    expect(again.orders).toBe(0);
  });

  test('other skins get none of it', async ({ page }) => {
    const calls = await openChats(page, '');
    await expect(page.locator('#list .contact')).toHaveCount(3);
    await expect(page.locator('#cmRow')).toHaveCount(0);
    await expect(page.locator('.lbl.cm')).toHaveCount(0);
    expect(calls.orders).toBe(0);
  });
});

test.describe('store screens (ecom.html)', () => {
  test.use({ viewport: { width: 1440, height: 900 } });
  async function openEcom(page, qs = '', { slow = false } = {}) {
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.protocol === 'file:') return route.continue();
      if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') return route.abort();
      if (url.pathname === '/ecom/client') return route.fulfill({ json: { Id: 7, client_name: 'Kochi Looms', ecom_table_ids: JSON.stringify({ orders: 'o', products: 'p' }) } });
      if (url.pathname === '/ecom/orders') return slow ? undefined : route.fulfill({ json: { list: ORDERS } });
      if (url.pathname === '/ecom/products') return slow ? undefined : route.fulfill({ json: { list: PRODUCTS } });
      return route.fulfill({ json: { list: [] } });
    });
    await page.goto(file('ecom.html') + '?client=7&tab=orders' + qs, { waitUntil: 'domcontentloaded' });
  }

  test('orders paint from the copy on this PC while the network is still answering', async ({ page }) => {
    await openEcom(page);
    await expect(page.locator('#ordersTbody tr')).toHaveCount(3);
    await page.unroute('**/*');
    await openEcom(page, '', { slow: true });
    await expect(page.locator('#ordersTbody tr')).toHaveCount(3);
    await expect(page.locator('#ordersTbody')).toContainText('ORD-2');
  });

  test('a status link filters the list with a clear way back; an order link opens that order', async ({ page }) => {
    await openEcom(page, '&ostatus=shipped');
    await expect(page.locator('#ordersTbody tr')).toHaveCount(1);
    await expect(page.locator('#orderFilterNote')).toContainText('Shipped');
    await page.locator('#orderFilterNote button').click();
    await expect(page.locator('#ordersTbody tr')).toHaveCount(3);
    await page.evaluate(() => ecomGoto('orders', '', { order: 2 }));
    await expect(page.locator('#orderModalOverlay')).toHaveClass(/active/);
    await expect(page.locator('#omCustomerName')).toHaveValue('Asha');
  });

  test('a new order from a chat comes prefilled', async ({ page }) => {
    await openEcom(page);
    await expect(page.locator('#ordersTbody tr')).toHaveCount(3);
    await page.evaluate(() => ecomGoto('orders', 'new', { name: 'Binu', phone: '919800000003' }));
    await expect(page.locator('#omCustomerName')).toHaveValue('Binu');
    await expect(page.locator('#omCustomerPhone')).toHaveValue('919800000003');
  });
});

test.describe('dashboard store workspace links', () => {
  test.use({ viewport: { width: 1440, height: 900 } });
  test('Home shows the store queues; Chats opens as the Commerce Inbox; an order opens its chat', async ({ page }) => {
    await page.route('**/*', route => {
      const url = route.request().url();
      if (url.startsWith('file://')) return route.continue();
      if (url.startsWith(WORKER)) {
        const u = new URL(url);
        if (u.pathname === '/ecom/orders') return route.fulfill({ json: { list: ORDERS } });
        if (u.pathname === '/ecom/products') return route.fulfill({ json: { list: PRODUCTS } });
        return route.fulfill({ json: { list: [] } });
      }
      return route.abort();
    });
    await page.goto(file('dashboard.html'), { waitUntil: 'domcontentloaded' });
    await page.evaluate(() => {
      document.getElementById('app').classList.add('show');
      document.getElementById('gate')?.style.setProperty('display', 'none');
      // @ts-ignore
      clientId = 7; clientRecord = { industry: 'ecommerce', ecom_enabled: 'Yes', client_name: 'Kochi Looms' }; sessionToken = 't'; myEmail = '';
      // @ts-ignore
      allLeads = [{ Id: 1, Name: 'Murshid', Phone: '919800000001', Stage: 'new' }, { Id: 2, Name: 'Asha', Phone: '919800000002', Stage: 'new' }];
      // @ts-ignore
      applyTheme('ecommerce'); navigate('home');
    });
    const queue = page.locator('.cv-queue');
    await expect(queue.locator('button', { hasText: 'New orders to confirm' })).toContainText('1');
    await expect(queue.locator('button', { hasText: 'Shipped, not delivered' })).toContainText('1');
    await expect.poll(() => page.evaluate(() => window.LVEcomCache.get(7, 'orders')?.data?.length)).toBe(3);

    // Purple Commerce Inbox accent across the workspace.
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim())).toBe('#7C3AED');

    await page.evaluate(() => navigate('chats'));
    await expect.poll(() => page.locator('#chatsFrame').getAttribute('src')).toContain('skin=commerce');
    // On Chats the store menu shrinks to an icon rail (names on hover); a section icon or ☰ opens it in full.
    await expect(page.locator('html')).toHaveClass(/cv-chats/);
    const side = page.locator('#commerceSide');
    await expect(side).toBeVisible();
    expect((await side.boundingBox()).width).toBeLessThan(70);
    await expect(side.locator('.cv-item[data-cv-page="cvorders"] .cv-lbl')).toBeHidden();
    await expect(side.locator('.cv-item[data-cv-page="cvorders"]')).toHaveAttribute('title', /^Orders — /);
    if (process.env.SHOT3) await page.screenshot({ path: process.env.SHOT3 });
    await side.locator('.cv-grp-h').first().click();
    await expect(side.locator('.cv-item[data-cv-page="cvorders"] .cv-lbl')).toBeVisible();
    expect((await side.boundingBox()).width).toBeGreaterThan(200);
    await expect(side.locator('.cv-grp').first()).toHaveClass(/open/);
    if (process.env.SHOT2) await page.screenshot({ path: process.env.SHOT2 });
    await page.locator('#cvSideBack').click({ position: { x: 900, y: 400 } });
    expect((await side.boundingBox()).width).toBeLessThan(70);
    await page.evaluate(() => cvToggleSide());
    await expect(side.locator('.cv-item[data-cv-page="cvorders"] .cv-lbl')).toBeVisible();
    await page.locator('#cvSideBack').click({ position: { x: 900, y: 400 } });

    // ecom.html's 💬 on an order → that customer's chat.
    await page.evaluate(() => navigate('home'));
    await expect(page.locator('#commerceSide .cv-item[data-cv-page="cvorders"] .cv-lbl')).toBeVisible();
    await page.evaluate(() => window.postMessage({ source: 'lv-ecom', type: 'ecom:chat', phone: '+91 98000 00002', name: 'Asha' }, '*'));
    await expect(page.locator('#pageChats')).toBeVisible();
    // @ts-ignore
    await expect.poll(() => page.evaluate(() => _chatLeadId)).toBe(2);
  });
  test('an old cached Chats page (no Commerce Inbox) under the new dashboard is reloaded once', async ({ page }) => {
    await page.route('**/*', route => (route.request().url().startsWith('file://') ? route.continue() : route.abort()));
    await page.goto(file('dashboard.html'), { waitUntil: 'domcontentloaded' });
    const loads = await page.evaluate(async () => {
      const fake = (hasSkin, src) => {
        const f = { n: 0, src, getAttribute: () => f.src, removeAttribute: () => {}, setAttribute: (k, v) => { f.n++; f.src = v; },
          contentDocument: { documentElement: { classList: { contains: c => c === 'skin-c' && hasSkin } } } };
        return f;
      };
      const fresh = fake(true, 'chats.html?client=7&skin=commerce');
      const plain = fake(false, 'chats.html?client=7');
      const stale = fake(false, 'chats.html?client=7&skin=commerce');
      // @ts-ignore
      _chatsCheckSkin(fresh); _chatsCheckSkin(plain); _chatsCheckSkin(stale); _chatsCheckSkin(stale);
      await new Promise(r => setTimeout(r, 1700));
      // @ts-ignore
      _chatsCheckSkin(stale);
      await new Promise(r => setTimeout(r, 1700));
      return [fresh.n, plain.n, stale.n, stale.src];
    });
    expect(loads).toEqual([0, 0, 1, 'chats.html?client=7&skin=commerce']);
  });
});

// "Orders received by Reshma show under Shahana": the chat's owner and the person who took the order
// are two different people, and the customer's chat may be far down the list (not loaded yet).
test.describe('Order taken by', () => {
  test.use({ viewport: { width: 1440, height: 900 } });
  const R = 'reshma@x.test', S = 'shahana@x.test';
  const order = (Id, phone, by, name, more = {}) => ({ Id, order_id: 'ORD-' + Id, customer_phone: phone, order_date: day(Id), total: 100 * Id, currency: 'INR', status: 'shipped', taken_by: by, taken_by_name: name, ...more });
  async function open(page, { orders, index = null, pageInfo } = {}) {
    const calls = { phones: [], index: 0, search: [] };
    const mk = (id, name, phone, owner, inbox = '9') => ({ ...conv(id, name, phone), assignee_email: owner, inbox_id: inbox });
    const first = [mk(1, 'Asha', '919800000001', S), mk(2, 'Binu', '919800000002', S)];
    const far = [mk(70, 'Chitra', '919800000070', S, '8'), mk(71, 'Devi', '919800000071', R)];
    await page.route('**/*', route => {
      const req = route.request(), url = new URL(req.url()), p = url.pathname;
      if (url.protocol === 'file:') return route.continue();
      if (p.endsWith('/session/me')) return route.fulfill({ json: { email: 'o@x.test', client: { authentik_email: 'o@x.test' } } });
      if (p.endsWith('/chats/v2/bootstrap')) return route.fulfill({ json: { version: 'v1', me: { email: 'o@x.test', staff: false }, agents: [{ email: R, name: 'Reshma' }, { email: S, name: 'Shahana' }], labels: [], inboxes: [], canned: [], settings: {}, views: [], macros: [] } });
      if (p.endsWith('/chats/v2/counts')) return route.fulfill({ json: { all: 7632, unread: 0, by_assignee: { [R]: { whatsapp: 1 }, [S]: { whatsapp: 3 } } } });
      if (p.endsWith('/chats/v2/list')) return route.fulfill({ json: { rows: url.searchParams.get('updated_since') !== null ? [] : first, cursor: url.searchParams.get('cursor') ? null : 'more' } });
      if (p.endsWith('/chats/v2/by-phones')) { const ph = req.postDataJSON().phones; calls.phones.push(ph); return route.fulfill({ json: { rows: [...first, ...far].filter(r => ph.includes(r.phone.slice(-10))) } }); }
      if (p.endsWith('/chats/v2/search')) { calls.search.push(url.searchParams.get('q')); return route.fulfill({ json: { rows: far.filter(r => r.phone.includes(url.searchParams.get('q'))) } }); }
      if (p.endsWith('/chats/v2/thread')) return route.fulfill({ json: { messages: [{ id: 1, role: 'user', content: 'Hi', ts: minsAgo(5) }], has_more: false, conversation: first[0] } });
      if (p === '/ecom/orders/index') { calls.index++; return route.fulfill({ json: { list: index } }); }
      if (p === '/ecom/orders') return route.fulfill({ json: { list: orders, pageInfo } });
      if (p === '/ecom/client') return route.fulfill({ json: { Id: 48 } });
      return route.fulfill({ json: {} });
    });
    await page.goto(file('chats.html') + '?client=48&token=t&skin=commerce', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#list .contact').first()).toBeVisible();
    return calls;
  }
  const names = page => page.locator('#list .contact .name');
  const BASE = [order(1, '919800000001', R, 'Reshma'), order(2, '919800000002', S, 'Shahana'), order(3, '+91 98000 00070', R, 'Reshma'), order(4, '919800000099', R, 'Reshma')];

  test('lists the orders a person took, whoever owns the chat, including chats not loaded yet', async ({ page }) => {
    const calls = await open(page, { orders: BASE });
    await expect(page.locator('#list .contact', { hasText: 'Asha' }).locator('.cmby')).toContainText('Reshma');
    await expect(page.locator('#cmFolders .fd[data-s="shipped"] .n')).toHaveText('4');
    await page.locator('#cmListHead [data-a="filter"]').click();
    await expect(page.locator('[data-sec="assignee"] label')).toHaveText('Chat owner');
    await expect(page.locator('#flt-taken')).toContainText('Reshma (3)');
    await page.locator('#flt-taken').selectOption(R);
    await expect(names(page)).toHaveText(['Asha', 'Chitra']);
    if (process.env.TAKEN_SHOT) await page.screenshot({ path: process.env.TAKEN_SHOT });
    expect(calls.phones.flat().sort()).toEqual(['9800000070', '9800000099']);
    // The customer with no chat is left out of the counts.
    await expect(page.locator('#cmFolders .fd[data-s="shipped"] .n')).toHaveText('2');
    await page.locator('#flt-taken').selectOption(S);
    await expect(names(page)).toHaveText(['Binu']);
    await page.locator('#fltPanel .clr').click();
    await page.locator('#fltPanel .done').click();
    await page.locator('#list .contact', { hasText: 'Asha' }).click();
    await expect(page.locator('#cmStrip')).toContainText('Order taken by');
    await expect(page.locator('#cmStrip')).toContainText('Reshma');
  });

  test('a number from Orders is found however it is written, and search respects the filters', async ({ page }) => {
    const calls = await open(page, { orders: BASE });
    await page.locator('#cmListHead [data-a="search"]').click();
    await page.locator('#search').fill('+91 98000 00070');
    await expect(names(page)).toHaveText(['Chitra']);
    expect(calls.search).toEqual(['9800000070']);
    await page.locator('#cmListHead [data-a="filter"]').click();
    await page.locator('#flt-assignee').selectOption(R);
    await expect(page.locator('#list')).toContainText('No chats match this search with the filters that are on');
    await page.locator('#fltPanel .done').click();
    await page.locator('#listClear').click();
    await expect(names(page)).toHaveText(['Chitra']);
  });

  test('older orders come from the full index when the store has more than one page', async ({ page }) => {
    const calls = await open(page, { orders: BASE.slice(0, 2), index: BASE, pageInfo: { isLastPage: false } });
    await expect(page.locator('#cmFolders .fd[data-s="ordered"] .n')).toHaveText('4');
    expect(calls.index).toBe(1);
    await page.locator('#cmFolders .fd[data-s="shipped"]').click();
    await expect(names(page)).toHaveText(['Asha', 'Binu', 'Chitra']);
  });
});
