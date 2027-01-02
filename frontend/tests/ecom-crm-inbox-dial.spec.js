// Ecom CRM skin: Power Dial (ecom-crm-dial.js) and the WhatsApp-style message menu the skin adds to
// the Inbox it opens (ecom-crm-inbox.js). Files are served from disk on a fake https address, so the
// Inbox frame is the same site as the skin, as in production. Every Worker request is mocked.
import { test, expect, devices } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

test.use({ serviceWorkers: 'block' });
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SITE = 'https://store.test', WORKER = 'https://leadvyne-api-proxy.leadvyne.workers.dev', OWNER = 'owner@shop.example', STAFF = 'riya@shop.example';
const TYPES = { html: 'text/html', js: 'text/javascript', css: 'text/css', json: 'application/json', png: 'image/png' };
const ago = m => new Date(Date.now() - m * 6e4).toISOString(), day = n => ago(n * 1440).slice(0, 10);
const client = { Id: 7, client_name: 'Tiny Threads', industry: 'ecommerce', ecom_enabled: 'Yes', authentik_email: OWNER, team_emails: STAFF, team_names: JSON.stringify({ [STAFF]: 'Riya' }), team_permissions: '{}', deal_currency: 'INR', bot_config: '{}', custom_dashboard: 'ecom-crm' };
const order = (Id, name, phone, status, state) => ({ Id, order_id: 'A-' + Id, customer_name: name, customer_phone: phone, items: '1x Baby Set', total: 800, currency: 'INR', status, order_date: day(0), money: { state, net: 800, refund: 0, cost: 0, profit: 800, cost_missing: [], set: {} } });
const MSGS = [
  { id: 11, role: 'user', content: 'Is the *pink* set available?\nSize 2', ts: ago(50), sender_type: 'customer' },
  { id: 12, role: 'assistant', content: 'Yes, it is ₹800', ts: ago(45), sender_type: 'agent', sender_name: 'Riya', sender_email: STAFF },
  { id: 13, role: 'user', content: 'Ok send it', ts: ago(40), reply_to: { who: 'You', snippet: 'Yes, it is ₹800' } },
];
async function boot(page, { me = OWNER, hash = '', failSave = false } = {}) {
  const st = { calls: [], errors: [], failSave, leads: [
    { Id: 41, Name: 'Asha', Phone: '919876543210', Owner: '', Date: day(0), LastMsgAt: ago(40), LastCustomerMsgAt: ago(40), CallLog: JSON.stringify([{ outcome: 'No Answer', at: ago(600), notes: 'rang out', by: STAFF }]) },
    { Id: 42, Name: 'Devi <b>x</b>', Phone: '919800000004', Owner: STAFF, Date: day(0), LastMsgAt: ago(60), LastCustomerMsgAt: ago(60), CallLog: '', Tags: 'Callback' },
    { Id: 43, Name: 'Done', Phone: '919800000009', Owner: '', Date: day(0), LastMsgAt: ago(60), CallLog: JSON.stringify([{ outcome: 'Answered', at: ago(60) }]), Tags: 'No Answer' }] };
  page.on('pageerror', e => st.errors.push(e.message));
  await page.addInitScript(me => { if (!localStorage.getItem('lv_session')) { localStorage.setItem('lv_session', 't'); localStorage.setItem('lv_me_email', me); } }, me);
  // Headless Chrome's "open the phone app?" prompt would swallow every later click.
  await page.addInitScript(() => { window.dialed = []; document.addEventListener('click', e => { const a = e.target.closest?.('a[href^="tel:"]:not([data-act])'); if (a) { e.preventDefault(); window.dialed.push(a.getAttribute('href')); } }); });
  await page.route('**/*', async route => {
    const req = route.request(), u = new URL(req.url());
    if (u.origin === SITE) {
      const f = path.join(ROOT, u.pathname);
      if (/^\/(ecom|dashboard|broadcast)\.html$/.test(u.pathname) || u.pathname === '/sw.js') return route.fulfill({ contentType: 'text/html', body: '<!DOCTYPE html>stub' });
      return fs.existsSync(f) ? route.fulfill({ contentType: TYPES[f.split('.').pop()] || 'text/plain', body: fs.readFileSync(f) }) : route.fulfill({ status: 404, body: '' });
    }
    if (u.origin !== WORKER) return route.abort();
    const p = u.pathname, m = req.method(); let body = null; try { body = req.postDataJSON(); } catch (e) {}
    st.calls.push({ m, p, body });
    if (p === '/session/me') return route.fulfill({ json: { client_id: '7', client, email: me } });
    if (p === '/ecom-crm/data') return route.fulfill({ json: { ok: true, full: me === OWNER, me, accounting: false, orders: [order(11, 'Asha', '919876543210', 'draft', 'draft'), order(12, 'Binu', '9800000002', 'received', 'unpaid')], products: [], customers: [], expenses: [], config: { vip_spend: 5000, inactive_days: 60 } } });
    if (p === '/ai-provider/config') return route.fulfill({ json: { config: { connected: true, enabled: true, provider: 'anthropic', model: 'claude-x', providers: { anthropic: { label: 'Claude (Anthropic)' } } }, server_ready: true } });
    if (p.startsWith('/nocodb/api/v2/meta/')) return route.fulfill({ json: { columns: ['Id', 'Name', 'Phone', 'Owner', 'Date', 'LastMsgAt', 'LastCustomerMsgAt', 'Stage', 'CallLog', 'Tags', 'ReminderDate'].map(title => ({ title })) } });
    const one = p.match(/records\/(\d+)$/); if (one) return route.fulfill({ json: st.leads.find(l => l.Id === Number(one[1])) });
    if (p.startsWith('/nocodb/') && m === 'PATCH') { if (st.failSave) return route.fulfill({ status: 500, json: { error: 'busy' } }); Object.assign(st.leads.find(l => l.Id === body.Id), body); return route.fulfill({ json: { ok: true } }); }
    if (p.startsWith('/nocodb/')) return route.fulfill({ json: { list: st.leads } });
    if (p === '/chats/v2/bootstrap') return route.fulfill({ json: { version: 'v1', me: { email: me, staff: false }, agents: [{ email: OWNER, name: 'Boss' }], labels: [], inboxes: [], canned: [], settings: {}, views: [], macros: [] } });
    if (p === '/chats/v2/counts') return route.fulfill({ json: { all: 1, unread_by_channel: {} } });
    if (p === '/chats/v2/list') return route.fulfill({ json: { rows: u.searchParams.has('updated_since') ? [] : [{ lead_id: 41, client_id: 7, channel: 'whatsapp', name: 'Asha', phone: '919876543210', conv_id: '541', status: 'open', handover: 'No', labels: '', labels_key: ',', unread_count: 0, last_message_at: ago(40), last_customer_at: ago(40), last_message_preview: 'Ok send it', last_message_dir: 'in', updated_at: ago(40) }], cursor: null } });
    if (p === '/chats/v2/thread' || p === '/chat/messages') return route.fulfill({ json: { messages: MSGS, notes: [], has_more: false, conversation: null } });
    if (p === '/chat/send') return route.fulfill({ json: { ok: true, data: { id: 99, conv_id: '541' } } });
    return route.fulfill({ json: { ok: true } });
  });
  await page.goto(`${SITE}/ecom-crm.html${hash}`);
  await expect(page.locator('#app')).toBeVisible();
  return st;
}
async function inbox(page) {
  await page.evaluate(() => go('inbox'));
  const f = page.frameLocator('#frames iframe.on');
  await f.locator('.contact', { hasText: 'Asha' }).click();
  await expect(f.locator('.bubble', { hasText: 'Ok send it' })).toBeVisible();
  await expect(f.locator('.ecx-caret').first()).toBeAttached();
  return f;
}
const clip = page => page.evaluate(() => navigator.clipboard.readText());
const copyOk = ctx => ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: SITE });

test('inbox: right-click copies the message as it was written', async ({ page, context }) => {
  await copyOk(context); const st = await boot(page), f = await inbox(page);
  await f.locator('.bubble', { hasText: 'pink' }).click({ button: 'right' });
  await expect(f.getByRole('menuitem')).toHaveText([/Reply/, /Copy/, /Select messages/, /Forward/, /Translate/, /Create task/]);
  await f.getByRole('menuitem', { name: 'Copy' }).click();
  await expect(f.locator('#toast')).toHaveText('Message copied');
  expect(await clip(page)).toBe('Is the *pink* set available?\nSize 2');
  await expect(f.locator('#ecxMenu')).toHaveCount(0);
  expect(st.errors).toEqual([]);
});

test('inbox: copying is only reported when it worked', async ({ page }) => {
  await boot(page); const f = await inbox(page);
  await f.locator('body').evaluate(() => { navigator.clipboard.writeText = () => Promise.reject(new Error('no')); document.execCommand = () => false; });
  await f.locator('.bubble-row', { hasText: 'pink' }).hover();
  await f.locator('.bubble-row', { hasText: 'pink' }).locator('[data-act="copy"]').click();
  await expect(f.locator('#toast')).toContainText('Could not copy');
});

test('inbox: several messages copied like WhatsApp; the choice survives a redraw', async ({ page, context }) => {
  await copyOk(context); await boot(page); const f = await inbox(page);
  await f.locator('.bubble-row', { hasText: 'pink' }).hover();
  await f.locator('.bubble-row', { hasText: 'pink' }).locator('.ecx-caret').click();
  await f.getByRole('menuitem', { name: 'Select messages' }).click();
  await f.locator('.bubble-row', { hasText: 'Yes, it is' }).first().click();
  await f.locator('body').evaluate(() => drawMessages(false));
  await expect(f.locator('.ecx-on')).toHaveCount(2); await expect(f.locator('#ecxBar')).toContainText('2 selected');
  await f.locator('#ecxBar .go').click();
  expect((await clip(page)).replace(/\[[^\]]+\]/g, '[t]')).toBe('[t] Asha: Is the *pink* set available?\nSize 2\n[t] Riya: Yes, it is ₹800');
  await expect(f.locator('.ecx-sel')).toHaveCount(0);
});

test('inbox: a reply names the message it answers; a plain message does not; a quote opens the original', async ({ page }) => {
  const st = await boot(page), f = await inbox(page);
  await f.locator('.bubble', { hasText: 'pink' }).click({ button: 'right' });
  await f.getByRole('menuitem', { name: 'Reply' }).click();
  await expect(f.locator('#replyBox')).toContainText('pink');
  await f.locator('#msg').fill('Yes, size 2 is in stock'); await f.locator('#msg').press('Enter');
  await expect.poll(() => st.calls.find(c => c.p === '/chat/send')?.body).toMatchObject({ lead_id: 41, text: 'Yes, size 2 is in stock', reply_to: { msg_id: 11, who: 'Asha' } });
  await f.locator('#msg').fill('Anything else?'); await f.locator('#msg').press('Enter');
  await expect.poll(() => st.calls.filter(c => c.p === '/chat/send').length).toBe(2);
  expect(st.calls.filter(c => c.p === '/chat/send')[1].body.reply_to).toBeUndefined();
  await f.locator('.bubble-row', { hasText: 'Ok send it' }).locator('.quote').click();
  await expect(f.locator('.ecx-flash')).toContainText('Yes, it is ₹800');
});

test('chats.html opened by any other dashboard has no extra menu', async ({ page }) => {
  await boot(page); await page.goto(`${SITE}/chats.html?client=7&token=t&embed=1&skin=commerce`);
  await page.locator('.contact', { hasText: 'Asha' }).click(); await expect(page.locator('.bubble').first()).toBeVisible();
  await expect(page.locator('.ecx-caret')).toHaveCount(0);
});

test.describe('phone', () => {
  const { defaultBrowserType, ...phone } = devices['Pixel 7']; test.use(phone);
  test('press and hold opens the menu and it stays open; a tap elsewhere closes it', async ({ page, context }) => {
    await copyOk(context); await boot(page); const f = await inbox(page);
    const b = await f.locator('.bubble', { hasText: 'pink' }).boundingBox(), cdp = await context.newCDPSession(page), pt = [{ x: b.x + 30, y: b.y + 20 }];
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pt }); await page.waitForTimeout(600); await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(f.locator('#ecxMenu')).toBeVisible();
    await f.getByRole('menuitem', { name: 'Copy' }).tap(); await expect(f.locator('#toast')).toHaveText('Message copied');
    expect(await clip(page)).toContain('pink');
  });
  test('power dial fits the screen', async ({ page }) => {
    await boot(page, { hash: '#dial' }); await expect(page.locator('#page-dial tbody tr')).toHaveCount(2);
    await page.click('#dStart'); await expect(page.locator('.dial')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  });
});

test('power dial: call-back list, calling, logging on the lead and moving on', async ({ page }) => {
  const st = await boot(page); await expect(page.locator('#cntDial')).toHaveText('2');
  await page.click('#sideNav [data-page="dial"]');
  const rows = page.locator('#page-dial tbody tr');
  await expect(rows).toHaveCount(2); await expect(page.locator('#page-dial')).toContainText('Devi <b>x</b>'); await expect(page.locator('#page-dial')).not.toContainText('Done');
  await page.click('#dStart');
  const d = page.locator('.dial'); await expect(d).toContainText('1 of 2'); await expect(d).toContainText('Asha'); await expect(d).toContainText('rang out');
  await d.getByRole('button', { name: /Call Asha/ }).click();
  await expect(d).toHaveAttribute('data-state', 'live'); expect(await page.evaluate(() => window.dialed)).toEqual(['tel:+919876543210']); await page.fill('#dialNote', 'Wants pink'); await d.getByRole('button', { name: /End/ }).click();
  await page.keyboard.press('Escape'); await expect(d).toBeVisible();
  await d.getByRole('button', { name: /Call back in 2 hours/ }).click();
  await expect(d).toContainText('2 of 2');
  const b = st.calls.find(c => c.m === 'PATCH').body, log = JSON.parse(b.CallLog);
  expect(b).toMatchObject({ Id: 41, Owner: OWNER }); expect(new Date(b.ReminderDate) - Date.now()).toBeGreaterThan(60 * 6e4);
  expect(log).toHaveLength(2); expect(log[0]).toMatchObject({ outcome: 'Callback Requested', notes: 'Wants pink', by: OWNER, src: 'dial' }); expect(log[1].outcome).toBe('No Answer');
  await expect.poll(() => st.calls.find(c => c.p === '/chats/v2/note')?.body).toMatchObject({ lead_id: 41 });
  await d.getByRole('button', { name: 'Log without calling' }).click(); await page.keyboard.press('1');
  await expect(d).toHaveCount(0);
  const last = st.calls.filter(c => c.m === 'PATCH')[1].body; expect(last.Id).toBe(42); expect(last.Owner).toBeUndefined(); expect(JSON.parse(last.CallLog)[0]).toMatchObject({ outcome: 'Answered', src: 'manual' });
  await expect(rows).toHaveCount(1); expect(st.errors).toEqual([]);
});

test('power dial: a failed save keeps the notes; a reload picks the call up again; no chat → customer note', async ({ page }) => {
  const st = await boot(page, { failSave: true, hash: '#dial' });
  await page.locator('#page-dial tr', { hasText: 'Asha' }).locator('[data-act="dcall"]').click();
  await page.locator('.dial .dial-go').click(); await page.fill('#dialNote', 'Keep me'); await page.locator('[data-act="dend"]').click();
  await page.locator('.dial [data-v="Answered"]').click(); await expect(page.locator('.toast.err')).toContainText('Call not saved'); await expect(page.locator('#dialNote')).toHaveValue('Keep me');
  st.failSave = false; await page.reload();
  await expect(page.locator('.dial')).toHaveAttribute('data-state', 'outcome'); await expect(page.locator('#dialNote')).toHaveValue('Keep me');
  await page.locator('.dial [data-v="Answered"]').click(); await expect(page.locator('.dial')).toHaveCount(0);
  await page.click('[data-act="dlist"][data-v="unpaid"]'); await page.locator('#page-dial tr', { hasText: 'Binu' }).locator('[data-act="dcall"]').click();
  await expect(page.locator('.dial-who a')).toHaveAttribute('href', 'tel:9800000002');
  await page.click('[data-act="doutcome"]'); await page.locator('.dial [data-v="No Answer"]').click();
  await expect.poll(() => st.calls.find(c => c.p === '/ecom-crm/customer')?.body).toMatchObject({ phone: '9800000002', note: expect.stringContaining('No Answer') });
});

test('old view: owner gets it, staff do not; settings show the Claude connection', async ({ page }) => {
  await boot(page); await page.evaluate(() => go('settings')); await expect(page.locator('#aiState')).toContainText('Claude is connected (claude-x)');
  await page.click('#sideNav [data-act="oldview"][data-v="leads"]'); await page.waitForURL(/dashboard\.html\?classic=1&page=leads/);
});
test('old view is not offered to staff; they still have Power Dial', async ({ page }) => {
  await boot(page, { me: STAFF }); await expect(page.locator('#btnOldView')).toBeHidden(); await expect(page.locator('#sideNav [data-act="oldview"]')).toHaveCount(0);
  await expect(page.locator('#sideNav [data-page="dial"]')).toBeVisible();
});

test('screenshots', async ({ browser }) => {
  test.skip(!process.env.SHOTS, 'only on request');
  const page = await browser.newPage({ serviceWorkers: 'block', viewport: { width: 1360, height: 820 }, deviceScaleFactor: 2 });
  await boot(page, { hash: '#dial' }); await page.waitForTimeout(400); await page.screenshot({ path: `${process.env.SHOTS}/dial.png` });
  await page.click('#dStart'); await page.screenshot({ path: `${process.env.SHOTS}/dialer.png` }); await page.click('[data-act="dclose"]');
  const f = await inbox(page); await f.locator('.bubble', { hasText: 'pink' }).click({ button: 'right' }); await page.screenshot({ path: `${process.env.SHOTS}/menu.png` });
});
