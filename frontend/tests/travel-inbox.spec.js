// Travel Inbox: Chats with skin=travel for travel agencies (chats-travel.js) — the 4-column inbox built
// around the trip, reading the same Trips / Visa rows as travel-agency.html (ta_bookings / ta_cases)
// and keeping them on the PC so the next open paints before the network. Hermetic file:// setup.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sqliteD1 } from '../../cloudflare-worker/umrah-test-env.js';
import { handleTravelAccounts } from '../../cloudflare-worker/travel-accounts-routes.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const file = p => 'file://' + path.resolve(__dirname, '..', p);
const minsAgo = m => new Date(Date.now() - m * 60000).toISOString();
const plus = n => { const d = new Date(); d.setDate(d.getDate() + n); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };

const TRIPS = [
  { Id: 11, client_id: '48', client_name: 'Murshid', client_phone: '919800000001', destination: 'Dubai', departure_date: plus(20), adults: '2', children: '1', currency: 'INR', sell_price: 150000, deposit: 0, status: 'quoted', CreatedAt: minsAgo(60) },
  { Id: 12, client_id: '48', client_name: 'Asha', client_phone: '+91 98000 00002', destination: 'Thailand', departure_date: plus(5), return_date: plus(11), pax: 3, currency: 'INR', sell_price: 182000, deposit: 60000, status: 'advance_paid', CreatedAt: minsAgo(600) },
  { Id: 13, client_id: '48', client_name: 'Asha', client_phone: '919800000002', destination: 'Kashmir', departure_date: plus(-200), return_date: plus(-195), pax: 2, currency: 'INR', sell_price: 70000, deposit: 70000, status: 'completed', CreatedAt: minsAgo(400000) },
];
const CASES = [{ Id: 5, client_id: '48', client_phone: '919800000002', type: 'Thailand visa', status: 'Submitted', ref_no: 'TV-77' }];

function conv(id, name, phone) {
  return { lead_id: id, client_id: 48, channel: 'whatsapp', name, phone, conv_id: String(500 + id), inbox_id: '9', status: 'open', handover: 'No', assignee_email: '',
    priority: 0, labels: '', labels_key: ',', pinned: 0, unread_count: 0, last_read_at: minsAgo(9999), last_message_id: id, last_message_at: minsAgo(id),
    last_message_preview: `hello ${id}`, last_message_dir: 'in', last_sender: 'customer', last_customer_at: minsAgo(id), synced: 1, updated_at: minsAgo(60) };
}

async function openChats(page, skin = 'travel', { slowTrips = false, extra = [], accounts = null, qs = '' } = {}) {
  const calls = { trips: 0, cases: 0, tripPatch: [], transfer: [] };
  const rows = [conv(1, 'Murshid', '919800000001'), conv(2, 'Asha', '919800000002'), conv(3, 'Binu', '919800000003'), ...extra];
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url());
    if (url.protocol === 'file:') return route.continue();
    const p = url.pathname;
    // 💰 Accounts: the real Trip Accounts handler on in-memory SQLite, reading the same Trips rows.
    if (p.startsWith('/travel-acc/')) {
      if (!accounts) return route.fulfill({ status: 403, json: { error: 'Travel accounts are only for travel-agency accounts. Switch on Travel Agency first.' } });
      const res = await handleTravelAccounts(new Request(url.href, { method: req.method(), headers: { 'Content-Type': 'application/json', Authorization: 'Bearer o@x.test' }, body: req.method() === 'GET' ? undefined : req.postData() }), accounts.env, accounts.deps);
      return route.fulfill({ status: res.status, body: Buffer.from(await res.arrayBuffer()), headers: { 'Content-Type': 'application/json' } });
    }
    if (p.endsWith('/chat/transfer')) { const b = JSON.parse(req.postData() || '{}'); calls.transfer.push(b);
      return route.fulfill({ json: { ok: true, alert_sent: true, to: '+' + b.to_phone.replace(/\D/g, ''), lead: { TransferredTo: `${b.to_name} +${b.to_phone.replace(/\D/g, '')}`, TransferredAt: new Date().toISOString(), Handover: b.takeover ? 'Yes' : 'No', HandoverBy: 'o@x.test' },
        customer_text: `Hi Asha 😊\n\n*${b.to_name}* from our team will take care of your enquiry from here.` } }); }
    if (p.endsWith('/tables/bk/records') && req.method() === 'PATCH') { calls.tripPatch.push(JSON.parse(req.postData() || '{}')); return route.fulfill({ json: {} }); }
    if (p.endsWith('/session/me')) return route.fulfill({ json: { email: 'o@x.test', client: { authentik_email: 'o@x.test', industry: 'travel', business_name: 'Skyline Travels', ta_enabled: 'Yes', review_link: 'https://g.page/r/sky', team_whatsapp: JSON.stringify({ 'rahul@x.test': '+91 90000 11111' }), ta_table_ids: JSON.stringify({ bookings: 'bk', cases: 'cs' }) } } });
    if (p.endsWith('/chats/v2/bootstrap')) return route.fulfill({ json: { version: 'v1', me: { email: 'o@x.test', staff: false }, agents: [], labels: [], inboxes: [], canned: [], settings: {}, views: [], macros: [] } });
    if (p.endsWith('/chats/v2/counts')) return route.fulfill({ json: { all: 3, unread: 0, unread_by_channel: { whatsapp: 0, instagram: 0 } } });
    if (p.endsWith('/chats/v2/list')) return route.fulfill({ json: { rows: url.searchParams.get('updated_since') !== null ? [] : rows, cursor: null } });
    if (p.endsWith('/chats/v2/thread')) return route.fulfill({ json: { messages: [{ id: 1, role: 'user', content: 'Hi', ts: minsAgo(5) }], has_more: false, conversation: rows[0] } });
    if (p.endsWith('/tables/bk/records')) { calls.trips++; return slowTrips ? undefined : route.fulfill({ json: { list: TRIPS } }); }
    if (p.endsWith('/tables/cs/records')) { calls.cases++; return slowTrips ? undefined : route.fulfill({ json: { list: CASES } }); }
    return route.fulfill({ json: {} });
  });
  await page.goto(file('chats.html') + `?client=48&token=t${skin ? '&skin=' + skin : ''}${qs}`, { waitUntil: 'domcontentloaded' });
  return calls;
}

test.describe('Chats for travel agencies (skin=travel)', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('rows carry the trip, trip filters narrow the list, the chat shows its trip', async ({ page }) => {
    await page.setViewportSize({ width: 1000, height: 800 });
    await openChats(page);
    await expect(page.locator('html')).toHaveClass(/skin-t/);
    const murshid = page.locator('#list .contact', { hasText: 'Murshid' });
    // Two lines: one status chip; the trip itself is in its tooltip.
    await expect(murshid.locator('.tv-st')).toHaveText('Quoted');
    await expect(murshid.locator('.tv-st')).toHaveAttribute('title', /Dubai.*3 pax/);
    await expect(murshid.locator('.row3')).toHaveCount(0);
    // Asha's upcoming trip wins over the old travelled one; the phone format differs; her visa is open
    // and she departs within a week, so the row says so.
    const asha = page.locator('#list .contact', { hasText: 'Asha' });
    await expect(asha.locator('.tv-st')).toHaveAttribute('title', /Thailand/);
    await expect(asha.locator('.tv-st')).toHaveText('Docs pending');
    await expect(page.locator('#list .contact', { hasText: 'Binu' }).locator('.tv-st')).toHaveCount(0);

    await page.locator('#tvRow button[data-f="none"]').click();
    await expect(page.locator('#list .contact .name')).toHaveText(['Binu']);
    await page.locator('#tvRow button[data-f="none"]').click();
    await page.locator('#tvRow button[data-f="balance"]').click();
    await expect(page.locator('#list .contact .name')).toHaveText(['Asha']);
    await page.locator('#tvRow button[data-f="balance"]').click();
    await expect(page.locator('#list .contact')).toHaveCount(3);

    await asha.click();
    const strip = page.locator('#tvStrip');
    await expect(strip).toContainText('Thailand');
    await expect(strip).toContainText('₹60,000 / ₹1,82,000');
    await expect(strip.locator('.stp.cur')).toHaveText('Advance');
    await expect(strip).toContainText('Reply window');
    // Quick replies open in a box of their own — nothing is sent until the agent presses Send.
    await strip.locator('[data-a="pay"]').click();
    await expect(page.locator('#rvText')).toHaveValue(/balance of ₹1,22,000 is due for your Thailand trip/);
    await page.locator('#rvOv').getByRole('button', { name: 'Cancel' }).click();
    await expect(page.locator('#rvOv')).toBeHidden();
  });

  test('Ask trip details: the whole message is seen, edited for this send only and sent from the same view', async ({ page }) => {
    for (const size of [{ width: 390, height: 640 }, { width: 1440, height: 900 }]) {
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await page.setViewportSize(size);
      await openChats(page);
      const sent = [];
      await page.route('**/chat/send', async r => { sent.push(r.request().postDataJSON()); await r.fulfill({ json: { ok: true, data: {} } }); });
      await page.locator('#list .contact', { hasText: 'Binu' }).click();
      await page.locator('#msg').fill('half typed');
      const ask = page.locator('#tvStrip [data-a="ask"]');
      await ask.click();
      const box = page.locator('#rvText');
      await expect(box).toHaveValue(/could you share:\n• Destination\n• Travel dates\n[\s\S]*• Budget and hotel category$/);
      expect(await box.evaluate(el => el.scrollHeight <= el.clientHeight + 1)).toBe(true);
      const ready = await box.inputValue();
      await box.fill(ready + '\n• Pickup point');
      await expect(page.locator('#rvSend')).toBeInViewport();
      await page.locator('#rvSend').click();
      await expect.poll(() => sent.length).toBe(1);
      expect(sent[0].text).toContain('• Budget and hotel category\n• Pickup point');
      await expect(page.locator('#msg')).toHaveValue('half typed');
      await ask.click();
      await expect(box).toHaveValue(ready);
    }
  });

  test('Ask trip details after 24 hours: an approved template, with its fixed and editable parts shown', async ({ page }) => {
    const old = conv(9, 'Older', '919800000009'); old.last_customer_at = old.last_message_at = minsAgo(3000);
    await openChats(page, 'travel', { extra: [old] });
    await page.route('**/wa/templates**', r => r.fulfill({ json: { data: [{ name: 'trip_details', status: 'APPROVED', language: 'en', category: 'UTILITY', components: [{ type: 'BODY', text: 'Hi {{1}}, please share your travel dates.' }] }] } }));
    await page.route('**/chats/v2/thread**', r => r.fulfill({ json: { messages: [{ id: 1, role: 'user', content: 'Hi', ts: minsAgo(3000) }], has_more: false } }));
    await page.locator('#list .contact', { hasText: 'Older' }).click();
    await page.locator('#tvStrip [data-a="ask"]').click();
    await expect(page.locator('.rv-closed')).toContainText('approved template');
    await expect(page.locator('#rvSend')).toHaveCount(0);
    await page.locator('#rvTpl').click();
    await page.locator('.tpl-item').click();
    await expect(page.locator('.tpl-parts')).toContainText('Fixed by WhatsApp');
    await expect(page.locator('.tpl-parts mark')).toHaveText('{{1}}');
    await expect(page.locator('#tplV_1')).toHaveValue('Older');
  });

  test('PC: four columns — folders with the trip pipeline, chats, the conversation and the trip', async ({ page }) => {
    await openChats(page);
    await expect(page.locator('html')).toHaveClass(/tv4/);
    const folders = page.locator('#tvFolders');
    await expect(folders).toBeVisible();
    await expect(folders.locator('.fh')).toContainText('Skyline Travels');
    await expect(folders.locator('.fd[data-k="all"]')).toContainText('All');
    await expect(folders).toContainText('Sales pipeline');
    await expect(folders).toContainText('Operations');
    await expect(folders.locator('.fd[data-s="quoted"] .n')).toHaveText('1');
    await expect(folders.locator('.fd[data-s="soon"] .n')).toHaveText('1');
    await expect(folders.locator('.fd[data-s="docs"] .n')).toHaveClass(/red/);
    await folders.locator('.fd[data-s="quoted"]').click();
    await expect(page.locator('#list .contact .name')).toHaveText(['Murshid']);
    await expect(folders.locator('.fd[data-s="quoted"]')).toHaveClass(/on/);
    await folders.locator('.fd[data-k="all"]').click();
    await expect(page.locator('#list .contact')).toHaveCount(3);

    await page.locator('#list .contact', { hasText: 'Asha' }).click();
    await expect(page.locator('#tvBotBar')).toContainText('The bot is replying');
    const info = page.locator('#infoPanel');
    // Below 1600px the contact panel starts closed; the header button opens it.
    await expect(info).toBeHidden();
    await page.locator('#tvHeadBtns [data-h="info"]').click();
    await expect(info).toBeVisible();
    await expect(info.locator('.tv-prof')).toContainText('Asha');
    await expect(info.locator('.tv-kv')).toContainText('Thailand');
    await expect(info.locator('.tv-trip')).toHaveCount(2);
    await expect(info.locator('.tv-trip').first()).toContainText('Due ₹1,22,000');
    await expect(info.locator('.tv-case')).toContainText('TV-77');
    await page.locator('#tvMenuBtn').click();
    await expect(page.locator('#tvMenu')).toContainText('New trip / quote');
    await page.locator('#tvMenu [data-m="note"]').click();
    await expect(page.locator('#noteMode')).toHaveClass(/active/);
    if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
  });

  test('PC layout: folders collapse to icons, the contact panel hides, focus mode shows only the chat — all remembered', async ({ page }) => {
    await page.setViewportSize({ width: 1700, height: 900 });
    await openChats(page);
    const folders = page.locator('#tvFolders');
    await expect(folders.locator('.fd[data-s="quoted"] .t')).toBeVisible();
    // « collapses the folders to an icon bar; urgent counts stay as badges, names move to tooltips.
    await folders.locator('[data-rail]').click();
    await expect(page.locator('html')).toHaveClass(/tv-rail/);
    await expect(folders.locator('.fd[data-s="quoted"] .t')).toBeHidden();
    await expect(folders.locator('.fd[data-s="quoted"]')).toHaveAttribute('title', 'Quoted · 1');
    await expect(folders.locator('.fd[data-s="docs"] .n')).toBeVisible();
    expect(await folders.evaluate(el => el.getBoundingClientRect().width)).toBeLessThan(70);

    // From 1600px the panel opens with the chat; the header button (or its ✕) closes it.
    await page.locator('#list .contact', { hasText: 'Asha' }).click();
    const info = page.locator('#infoPanel');
    await expect(info).toBeVisible();
    await page.locator('#tvHeadBtns [data-h="info"]').click();
    await expect(info).toBeHidden();
    await page.locator('#list .contact', { hasText: 'Murshid' }).click();
    await expect(info).toBeHidden();                       // stays closed on the next chat

    // Focus mode: only the conversation, by button or the \ key.
    await page.locator('#tvHeadBtns [data-h="focus"]').click();
    await expect(page.locator('html')).toHaveClass(/tv-focus/);
    await expect(page.locator('#sidebar')).toBeHidden();
    await expect(folders).toBeHidden();
    const w = await page.locator('#main').evaluate(el => el.getBoundingClientRect().width);
    expect(w).toBeGreaterThan(1600);
    await page.keyboard.press('\\');
    await expect(page.locator('html')).not.toHaveClass(/tv-focus/);
    await expect(page.locator('#sidebar')).toBeVisible();
    // Typing a backslash in the reply box doesn't switch modes.
    await page.locator('#msg').fill('');
    await page.locator('#msg').press('\\');
    await expect(page.locator('html')).not.toHaveClass(/tv-focus/);

    // Remembered: the next open still has icon folders and the panel closed.
    await page.unroute('**/*');
    await openChats(page);
    await expect(page.locator('html')).toHaveClass(/tv-rail/);
    await page.locator('#list .contact', { hasText: 'Asha' }).click();
    await expect(page.locator('#infoPanel')).toBeHidden();
    if (process.env.SHOT2) { await page.locator('#tvHeadBtns [data-h="focus"]').click(); await page.locator('#tvHeadBtns [data-h="focus"]').click(); await page.screenshot({ path: process.env.SHOT2 }); }
  });

  test('trips are kept on the PC: the next open paints them before the network answers, and reuses a fresh copy', async ({ page }) => {
    const calls = await openChats(page);
    await expect(page.locator('#list .contact .tv-st').first()).toBeVisible();
    expect(calls.trips).toBe(1);
    await page.unroute('**/*');
    const again = await openChats(page, 'travel', { slowTrips: true });
    await expect(page.locator('#list .contact', { hasText: 'Murshid' }).locator('.tv-st')).toHaveAttribute('title', /Dubai/);
    await page.waitForTimeout(500);
    expect(again.trips).toBe(0);   // copy is under 2 minutes old: nothing fetched
  });

  test('the dashboard can hand Chats its fresh trips without a second fetch', async ({ page }) => {
    await openChats(page);
    await expect(page.locator('#list .contact .tv-st').first()).toBeVisible();
    // Simulate the parent's message (chats only accepts it from window.parent, which is itself here).
    await page.evaluate(trips => window.postMessage({ source: 'lv-dashboard', travel: { bookings: trips } }, '*'),
      [{ Id: 99, client_phone: '919800000003', destination: 'Maldives', status: 'confirmed', pax: 2 }]);
    await expect(page.locator('#list .contact', { hasText: 'Binu' }).locator('.tv-st')).toHaveAttribute('title', /Maldives/);
  });

  test('other skins get none of it', async ({ page }) => {
    const calls = await openChats(page, '');
    await expect(page.locator('#list .contact')).toHaveCount(3);
    await expect(page.locator('#tvRow')).toHaveCount(0);
    await expect(page.locator('.lbl.tv')).toHaveCount(0);
    await expect(page.locator('.tv-st')).toHaveCount(0);
    expect(calls.trips).toBe(0);
  });

  test('tidier rows: plain names, real initials, soft colours, line icons, semibold only when unread', async ({ page }) => {
    const riya = { ...conv(4, '◆ Riya 🌴', '919800000004'), unread_count: 2, last_message_preview: '🎤 Voice note' };
    const odd = { ...conv(5, '🌴✨', '919800000005'), last_message_dir: 'out', last_sender: 'bot', last_message_preview: '📷 Photo' };
    await openChats(page, 'travel', { extra: [riya, odd] });
    const r = page.locator('#list .contact[data-id="4"]');
    await expect(r.locator('.name')).toHaveText('Riya');
    await expect(r.locator('.name')).toHaveAttribute('title', '◆ Riya 🌴');
    await expect(r.locator('.avatar')).toHaveText('R');
    await expect(r.locator('.preview')).toHaveText(/^\s*Voice note$/);
    await expect(r.locator('.preview svg.tv-i')).toHaveCount(1);
    expect(await r.locator('.name').evaluate(el => getComputedStyle(el).fontWeight)).toBe('600');
    const o = page.locator('#list .contact[data-id="5"]');
    await expect(o.locator('.name')).toHaveText('+919800000005');   // nothing readable left → the number
    await expect(o.locator('.avatar')).toHaveText('#');
    await expect(o.locator('.preview')).not.toContainText('🤖');
    await expect(o.locator('.preview')).not.toContainText('📷');
    expect(await o.locator('.name').evaluate(el => getComputedStyle(el).fontWeight)).toBe('500');
    // The same name always gets the same soft colour, and not every row shares one.
    const bgs = await page.locator('#list .contact .avatar').evaluateAll(els => els.map(el => getComputedStyle(el).backgroundColor));
    expect(new Set(bgs).size).toBeGreaterThan(1);
    // No emoji left in the list's own marks.
    expect(await page.locator('#list').innerText()).not.toMatch(/[🤖👤📌⏱]/u);

    // Header: line icons, call · WhatsApp | focus · panel · ⋮
    await page.locator('#list .contact', { hasText: 'Asha' }).click();
    await expect(page.locator('#botPill svg')).toHaveCount(1);
    expect(await page.locator('#hdrCtl').innerText()).not.toMatch(/[🤖👤🗂]/u);
    const order = await page.locator('.chat-actions > *:visible').evaluateAll(els => els.map(el => [el.id, +getComputedStyle(el).order]).sort((a, b) => a[1] - b[1]).map(x => x[0]));
    expect(order.indexOf('callBtn')).toBeLessThan(order.indexOf('tvHeadBtns'));
    expect(order.indexOf('tvHeadBtns')).toBeLessThan(order.indexOf('menuBtn'));
    if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
  });

  test('labels: a button in the chat header adds and removes them', async ({ page }) => {
    await openChats(page);
    const acts = [], row = conv(2, 'Asha', '919800000002');
    let labels = ['VIP'];
    await page.route('**/chats/v2/bootstrap', r => r.fulfill({ json: { version: 'v1', travel: true, me: { email: 'o@x.test', staff: false }, agents: [], labels: ['VIP', "Don't call"], inboxes: [], canned: [], settings: {}, views: [], macros: [] } }));
    const now = () => ({ ...row, labels: labels.join(', '), labels_key: ',' + labels.map(x => x.toLowerCase()).join(',') + ',' });
    await page.route('**/chats/v2/list*', r => r.fulfill({ json: { rows: r.request().url().includes('updated_since') ? [] : [now()], cursor: null } }));
    await page.route('**/chats/v2/act', r => {
      const b = r.request().postDataJSON(); acts.push(b);
      labels = b.op === 'label_add' ? [...labels, b.args.label] : labels.filter(x => x !== b.args.label);
      return r.fulfill({ json: { rows: [now()] } });
    });
    await page.evaluate(() => localStorage.clear());   // the settings kept from the first load
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator('#list .contact', { hasText: 'Asha' }).click();
    const btn = page.locator('#lblBtn'), pick = t => page.locator('#ddMenu button', { hasText: t });
    await expect(btn).toBeInViewport({ ratio: 1 });
    await expect(btn.locator('svg')).toHaveCount(1);
    await expect(btn).toHaveText(/Labels\s*1/);
    await btn.click(); await pick("Don't call").click();
    await expect.poll(() => acts.at(-1)).toMatchObject({ op: 'label_add', ids: [2], args: { label: "Don't call" } });
    await expect(btn).toHaveText(/Labels\s*2/);
    await btn.click(); await pick('VIP').click();
    await expect.poll(() => acts.at(-1)).toMatchObject({ op: 'label_remove', args: { label: 'VIP' } });
    await expect(btn).toHaveAttribute('title', /Labels: Don't call/);
    if (process.env.SHOT_L) { await btn.click(); await page.screenshot({ path: process.env.SHOT_L }); }
    await page.setViewportSize({ width: 390, height: 844 });
    await btn.scrollIntoViewIfNeeded();
    await expect(btn).toBeInViewport({ ratio: 1 });
  });

  test('inside the Flight CRM (wide screen): opening a chat folds the folders; the first letter hides the side panels', async ({ page }) => {
    await page.setViewportSize({ width: 1900, height: 900 });
    await openChats(page, 'travel', { qs: '&embed=1&fcframe=1' });
    const html = page.locator('html');
    await expect(html).not.toHaveClass(/tv-rail/);
    await page.locator('#list .contact', { hasText: 'Asha' }).click();
    await expect(html).toHaveClass(/tv-rail/);
    expect(await page.evaluate(() => localStorage.getItem('lv_tv_rail'))).toBeNull();   // the saved « choice is untouched
    await page.locator('#msg').pressSequentially('H');
    await expect(html).toHaveClass(/tv-typing/);
    await expect(page.locator('#tvFolders')).toBeHidden();
  });

  test('outside the CRM, a wide screen keeps its folders when a chat opens', async ({ page }) => {
    await page.setViewportSize({ width: 1900, height: 900 });
    await openChats(page);
    await page.locator('#list .contact', { hasText: 'Asha' }).click();
    await page.locator('#msg').pressSequentially('Hi');
    await page.waitForTimeout(300);
    await expect(page.locator('html')).not.toHaveClass(/tv-rail/);
    await expect(page.locator('html')).not.toHaveClass(/tv-typing/);
  });

  test('typing hides the side panels; they come back on the left edge, Esc, an empty box, send or another chat', async ({ page }) => {
    await openChats(page);
    const html = page.locator('html');
    await page.locator('#list .contact', { hasText: 'Asha' }).click();
    await page.locator('#tvHeadBtns [data-h="info"]').click();
    await expect(page.locator('#infoPanel')).toBeVisible();
    const msg = page.locator('#msg');
    // A few letters: nothing moves yet.
    await msg.pressSequentially('Hi');
    await expect(html).not.toHaveClass(/tv-typing/);
    await msg.pressSequentially(' Asha, your Thailand');
    await expect(html).toHaveClass(/tv-typing/);
    await expect(page.locator('#tvFolders')).toBeHidden();
    await expect(page.locator('#infoPanel')).toBeHidden();
    expect(await page.locator('#sidebar').evaluate(el => el.getBoundingClientRect().width)).toBeLessThan(80);
    await expect(page.locator('#list .contact .avatar').first()).toBeVisible();
    if (process.env.SHOT2) await page.screenshot({ path: process.env.SHOT2 });

    // Mouse to the left edge → back, and they stay back while this message is typed.
    await page.mouse.move(600, 400);
    await page.mouse.move(30, 400);
    await expect(html).not.toHaveClass(/tv-typing/);
    await expect(page.locator('#tvFolders')).toBeVisible();
    await expect(page.locator('#infoPanel')).toBeVisible();
    await page.mouse.move(900, 400);
    await msg.pressSequentially(' trip is confirmed');
    await page.waitForTimeout(300);
    await expect(html).not.toHaveClass(/tv-typing/);

    // An empty box starts over; Esc brings them back.
    await msg.fill('');
    await msg.pressSequentially('Your visa has been approved');
    await expect(html).toHaveClass(/tv-typing/);
    await page.keyboard.press('Escape');
    await expect(html).not.toHaveClass(/tv-typing/);

    // A short message still hides them after about 2 seconds.
    await msg.fill('');
    await msg.pressSequentially('ok');
    await expect(html).toHaveClass(/tv-typing/, { timeout: 4000 });
    // Another chat → back.
    await page.mouse.move(900, 400);
    await page.evaluate(() => openConversation(1));
    await expect(html).not.toHaveClass(/tv-typing/);

    // Internal notes don't trigger it.
    await page.locator('#tvMenuBtn').click();
    await page.locator('#tvMenu [data-m="note"]').click();
    await msg.pressSequentially('Customer asked about the visa fee again');
    await page.waitForTimeout(300);
    await expect(html).not.toHaveClass(/tv-typing/);

    // The ☰ switch turns it off (remembered).
    await page.evaluate(() => setComposeMode('reply'));
    await msg.fill('');
    await page.locator('#tvMenuBtn').click();
    await expect(page.locator('#tvMenu [data-m="auto"] .sw')).toHaveClass(/on/);
    await page.locator('#tvMenu [data-m="auto"]').click();
    await msg.pressSequentially('This message is long enough to hide');
    await page.waitForTimeout(300);
    await expect(html).not.toHaveClass(/tv-typing/);
    expect(await page.evaluate(() => localStorage.getItem('lv_tv_autofocus'))).toBe('0');
  });

  test('💰 Accounts in the side panel: value, paid and balance from the finance module; + Payment records a receipt and puts it in the reply', async ({ page }) => {
    const client = { Id: 48, ta_enabled: 'Yes', authentik_email: 'o@x.test', client_name: 'Skyline Travels', deal_currency: 'INR', ta_table_ids: JSON.stringify({ bookings: 'bk' }) };
    const accounts = { env: { DB: sqliteD1() }, deps: {
      requireSession: async () => ({ cid: '48', email: 'o@x.test' }), getClient: async () => client,
      json: (d, st = 200) => new Response(JSON.stringify(d), { status: st, headers: { 'Content-Type': 'application/json' } }),
      nccLatest: async (e, cid, prefix) => prefix.includes('bk') ? { text: JSON.stringify({ list: TRIPS }), savedAt: '' } : null } };
    const calls = await openChats(page, 'travel', { accounts });
    await page.locator('#list .contact', { hasText: 'Asha' }).click();
    await page.locator('#tvHeadBtns [data-h="info"]').click();
    const box = page.locator('#infoPanel .tv-acc');
    // Thailand (quote 1,82,000, 60,000 typed on the trip) + Kashmir (fully paid).
    await expect(box.locator('.tv-acc-tot')).toContainText('₹2,52,000');
    await expect(box.locator('.tv-acc-tot')).toContainText('₹1,22,000');
    const thai = box.locator('.tv-acc-t', { hasText: 'Thailand' });
    await expect(thai).toContainText('not in the books yet');
    await thai.locator('[data-c="acc-pay"]').click();
    await expect(thai.locator('.a-amt')).toHaveValue('122000');
    if (process.env.SHOT) await box.screenshot({ path: process.env.SHOT });
    await thai.locator('.a-amt').fill('60000');
    await thai.locator('.a-mtd').selectOption('Bank transfer');
    await thai.locator('.a-ref').fill('UTR1');
    await thai.locator('[data-c="acc-save"]').click();
    // Recorded in the books (the quote became the sale), receipt in the reply box — not sent.
    await expect(thai.locator('.tv-rc')).toContainText('TR-00001');
    await expect(thai).not.toContainText('not in the books yet');
    await expect(page.locator('#msg')).toHaveValue(/Payment receipt TR-00001[\s\S]*₹60,000[\s\S]*Bank transfer · ref UTR1[\s\S]*Balance ₹1,22,000/);
    expect(calls.tripPatch).toEqual([{ Id: 12, deposit: 60000 }]);
    const rows = accounts.env.DB;
    const m = await rows.prepare(`SELECT no, amount, method, ref, status FROM tf_money WHERE trip_id=12`).all();
    expect(m.results).toEqual([{ no: 'TR-00001', amount: 60000, method: 'Bank transfer', ref: 'UTR1', status: 'posted' }]);
    // 🧾 puts that receipt in the reply again.
    await page.locator('#msg').fill('');
    await thai.locator('[data-c="acc-rc"]').click();
    await expect(page.locator('#msg')).toHaveValue(/Payment receipt TR-00001/);
    // 🧾 Invoice: numbered once; with no WhatsApp Business API the invoice message goes into the reply box.
    await page.locator('#msg').fill('');
    await thai.locator('[data-c="acc-inv"]').click();
    await expect(page.locator('#msg')).toHaveValue(/\/inv\//);
    await expect(thai.locator('[data-c="acc-inv"]')).toContainText(/Invoice \S+/);
    const inv = await rows.prepare(`SELECT invoice_no FROM tf_trips WHERE trip_id=12`).first();
    expect(inv.invoice_no).toBeTruthy();
  });

  test('↪ Transfer: alerts the other number, puts the customer\'s message in the reply and stops the bot', async ({ page }) => {
    const calls = await openChats(page);
    await page.locator('#list .contact', { hasText: 'Asha' }).click();
    await page.locator('#tvHeadBtns [data-h="info"]').click();
    await page.locator('#infoPanel [data-c="transfer"]').click();
    const f = page.locator('#infoPanel .tv-tr');
    await f.locator('.t-who').selectOption('rahul@x.test');
    await expect(f.locator('.t-ph')).toHaveValue('+919000011111');
    await f.locator('.t-note').fill('Wants Triple sharing');
    await f.locator('[data-c="tr-save"]').click();
    await expect(page.locator('#msg')).toHaveValue(/\*rahul\* from our team will take care/);
    await expect(page.locator('#infoPanel')).toContainText('Transferred to rahul +919000011111');
    expect(calls.transfer).toEqual([{ lead_id: 2, to_phone: '+919000011111', to_name: 'rahul', note: 'Wants Triple sharing', takeover: true, status_label: 'New inquiry' }]);
  });

  test('💰 Accounts stays out of the way when Trip Accounts is not on', async ({ page }) => {
    await openChats(page);
    await page.locator('#list .contact', { hasText: 'Asha' }).click();
    await page.locator('#tvHeadBtns [data-h="info"]').click();
    await expect(page.locator('#infoPanel .tv-trip')).toHaveCount(2);
    await expect(page.locator('#infoPanel .tv-acc')).toBeEmpty();
  });
});
