// Cleaning module: the skin (cleaning.html) and the cleaners' phone page (cleaning-staff.html),
// against the real Worker with an in-memory database (tests/cleaning-worker.mjs).
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url)), url = f => 'file://' + path.resolve(dir, '..', f);
const WORKER = 'https://leadvyne-api-proxy.leadvyne.workers.dev', SHOTS = process.env.SHOTS || '';
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` }); };

async function world() {
  const p = spawn(process.execPath, ['--no-warnings', path.join(dir, 'cleaning-worker.mjs')]);
  const port = await new Promise((ok, no) => { let out = ''; p.stdout.on('data', d => { out += d; const m = out.match(/PORT (\d+)/); if (m) ok(m[1]); }); p.stderr.on('data', d => { out += d; }); p.on('exit', () => no(new Error(out))); });
  const base = 'http://127.0.0.1:' + port, sign = async email => (await (await fetch(base + '/__sign', { method: 'POST', body: JSON.stringify({ email }) })).json()).token;
  const api = async (email, route, body) => { const r = await fetch(base + '/cleaning/' + route, { method: body ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + await sign(email) }, ...(body ? { body: JSON.stringify(body) } : {}) }), d = await r.json(); if (!r.ok) throw new Error(route + ': ' + d.error); return d; };
  return { base, sign, api, stop: () => p.kill() };
}
async function open(browser, w, file, { email, ctx = {} } = {}) {
  const c = await browser.newContext({ viewport: { width: 1360, height: 860 }, ...ctx }), page = await c.newPage(), errors = [];
  page.on('pageerror', e => errors.push(e.message));
  if (email) { const t = await w.sign(email); await page.addInitScript(([t]) => localStorage.setItem('lv_session', t), [t]); }
  await page.route('**/*', async route => {
    const u = route.request().url();
    if (u.startsWith(WORKER)) { try { return await route.fulfill({ response: await route.fetch({ url: w.base + u.slice(WORKER.length) }) }); } catch (e) { return route.abort().catch(() => {}); } }   // a refresh still running when the test ends
    if (u.startsWith(w.base) || /^(blob|data):/.test(u)) return route.continue();
    if (u.startsWith('file://')) return /cleaning|dashboard-skins|twa\.js|lv-imp/.test(u) ? route.continue() : route.fulfill({ contentType: 'text/html', body: '<p>embedded</p>' });
    return route.abort();
  });
  await page.goto(url(file)); return { page, errors };
}
const OWNER = 'owner@clean.example', SUP = 'sup@clean.example';
const jpeg = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
async function seed(w, line = {}) {
  await w.api(OWNER, 'config', { roles: { [SUP]: 'supervisor' }, price_list: [{ name: 'Sofa cleaning', price: 150 }], grace_minutes: 180 });
  const cu = (await w.api(OWNER, 'customer', { name: 'Asha Rao', phone: '0501234567' })).id, si = (await w.api(OWNER, 'site', { customer_id: cu, name: 'Marina 1204', address: 'Dubai Marina', lat: 25.08, lng: 55.14 })).id;
  const s1 = (await w.api(OWNER, 'staff', { name: 'Mina K', phone: '0507777777' })).id, s2 = (await w.api(OWNER, 'staff', { name: 'Ravi P', phone: '0508888888' })).id, { today } = await w.api(OWNER, 'data');
  await w.api(OWNER, 'contract', { customer_id: cu, name: 'Asha home', billing_mode: 'per_visit', start_date: today, tax_pct: 5, lines: [{ site_id: si, service: 'Home cleaning', weekdays: [0, 1, 2, 3, 4, 5, 6], time: '09:00', minutes: 120, rate: 100, staff_ids: [s1], ...line }] });
  return { cu, si, s1, s2, today };
}

test('from an empty account to a planned schedule, by hand', async ({ browser }) => {
  const w = await world();
  try {
    const { page, errors } = await open(browser, w, 'cleaning.html', { email: OWNER });
    await expect(page.locator('#page')).toContainText('Only 3 steps'); await shot(page, '01-empty');
    await page.click('text=Add a cleaner'); await page.fill('#pn', 'Mina K'); await page.fill('#pp', '050 777 7777'); await page.click('[data-act="psave"]'); await expect(page.locator('.step.ok')).toContainText('Add your cleaners');
    // New customer: one question at a time; nothing is saved before the end.
    await page.click('text=Add a customer'); await page.click('[data-act="wnext"]'); await expect(page.locator('.toast.err')).toContainText('name');
    await page.fill('#w1', 'Asha <img src=x onerror=window.xss=1>'); await page.fill('#w2', '12'); await page.click('[data-act="wnext"]'); await expect(page.locator('.toast.err')).toContainText('full WhatsApp number'); await page.fill('#w2', '+971501234567'); await page.click('[data-act="wnext"]'); await expect(page.locator('.toast')).toHaveCount(0); await page.fill('#w4', 'Dubai Marina'); await page.click('[data-act="wnext"]');
    for (const d of ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']) await page.locator('#w6 label', { hasText: d }).click(); await page.locator('#w9 label', { hasText: 'Mina' }).click(); await shot(page, '02a-days'); await page.click('[data-act="wnext"]');
    await expect(page.locator('#modal')).toContainText('every day at 9:00 AM. Mina K will clean.'); await page.locator('#w11 label', { hasText: 'each job' }).click(); await page.fill('#w12', '120'); await shot(page, '02b-price'); 
    for (let n = 0; n < 3; n++) await page.click('[data-act="wback"]'); for (let n = 0; n < 3; n++) await page.click('[data-act="wnext"]'); await expect(page.locator('#w12')).toHaveValue('120');
    await page.click('[data-act="wsave"]'); await expect(page.locator('#modal')).toBeEmpty(); const d = await w.api(OWNER, 'data'); expect([d.customers.length, d.sites.length, d.contracts.length, d.contracts[0].billing_mode, d.contracts[0].lines[0].rates[0].rate]).toEqual([1, 1, 1, 'per_visit', 120]);
    await page.click('#nav [data-page="customers"]'); await page.click('.seg.big [data-page="contracts"]'); await expect(page.locator('#page')).toContainText('every day at 9:00 AM'); await page.locator('tr[data-act="contract"]').click(); await expect(page.locator('#lr0')).toHaveValue('120'); await shot(page, '02-plan'); await page.click('[data-act="ksave"]'); await expect(page.locator('#modal')).toBeEmpty();
    await page.click('#nav [data-page="schedule"]'); await expect(page.locator('.wd.now .job')).toContainText('Mina K'); await shot(page, '03-schedule');
    await page.click('#nav [data-page="inbox"]'); await expect(page.locator('#frames iframe.on')).toHaveAttribute('src', /chats\.html/);
    expect(await page.evaluate(() => window.xss)).toBeUndefined(); expect(errors).toEqual([]);
  } finally { w.stop(); }
});

test('a visit from the cleaner’s phone to a paid invoice', async ({ browser }) => {
  const w = await world();
  try {
    const { s1 } = await seed(w), { code } = await w.api(OWNER, 'staff-code', { id: s1 });
    const { page: s, errors: e1 } = await open(browser, w, 'cleaning-staff.html?c=7', { ctx: { viewport: { width: 390, height: 844 }, geolocation: { latitude: 25.2, longitude: 55.14 }, permissions: ['geolocation'] } });
    await s.fill('#ph', '0507777777'); await s.click('[data-a="have"]'); await s.fill('#cd', code); await s.click('[data-a="login"]'); await expect(s.locator('#main')).toContainText('Before you start'); await shot(s, '10-staff-consent'); await s.click('[data-a="consent"]');
    await expect(s.locator('#main')).toContainText('Marina 1204'); await shot(s, '11-staff-jobs'); await s.locator('[data-a="job"]').first().click(); await s.click('[data-a="in"]');
    await expect(s.locator('.msg')).toContainText('not at the site'); await s.context().setGeolocation({ latitude: 25.0802, longitude: 55.14 }); await s.fill('#why', 'x'); await s.click('[data-a="in"]');
    await expect(s.locator('[data-a="pic"]')).toBeVisible(); await s.locator('.k input').first().check(); await s.fill('#rep', 'Kitchen tap leaks');
    await s.setInputFiles('#cam', { name: 'a.png', mimeType: 'image/png', buffer: jpeg }); await expect(s.locator('[data-a="pic"]')).toContainText('1'); await expect(s.locator('#rep')).toHaveValue('Kitchen tap leaks'); await expect(s.locator('.k input').first()).toBeChecked(); await shot(s, '12-staff-working');
    await s.locator('[data-v="extra"]').click(); await s.fill('#xd', 'Clean the sofa'); await s.click('[data-a="extra"]'); await expect(s.locator('#main')).toContainText('Waiting for approval');
    await s.click('[data-a="out"]'); await s.click('[data-a="out2"]'); await expect(s.locator('.st').first()).toContainText('Finished'); await expect(s.locator('[data-a="pic"]')).toHaveCount(0);
    await s.selectOption('#lang', 'ar'); await expect(s.locator('html')).toHaveAttribute('dir', 'rtl'); await shot(s, '13-staff-ar'); expect(e1).toEqual([]);

    const { page: u, errors: e2 } = await open(browser, w, 'cleaning.html', { email: SUP });
    await expect(u.locator('#nav')).not.toContainText('Bills'); await u.click('#nav [data-page="approvals"]'); await expect(u.locator('#page')).toContainText('22 m from the site'); await shot(u, '20-approvals');
    await u.click('#page [data-act="approve"]'); await expect(u.locator('#page')).toContainText('Nothing to check');
    await u.click('.seg.big [data-page="extras"]'); await u.click('[data-act="extra"][data-v="1"]'); await expect(u.locator('#xu')).toHaveCount(0); await u.selectOption('#xp', 'Sofa cleaning'); await u.click('[data-act="xsave"]'); await expect(u.locator('#mtxt')).toHaveValue(/AED 150/); expect(e2).toEqual([]);
    const link = (await w.api(SUP, 'data')).extras[0].link; const { page: c } = await open(browser, w, 'cleaning-staff.html?c=7'); await c.goto(link); await shot(c, '30-customer-extra'); await c.click('text=Approve'); await expect(c.locator('main')).toContainText('You approved this work');

    const { page: o, errors: e3 } = await open(browser, w, 'cleaning.html', { email: OWNER });
    await o.click('#nav [data-page="approvals"]'); await o.click('.seg.big [data-page="extras"]'); await o.click('[data-act="xdone"]'); await o.click('[data-act="more"]'); await o.click('#nav [data-page="reports"]'); await expect(o.locator('#page h2').first()).toContainText('250'); await shot(o, '21-reports');
    await o.click('#nav [data-page="invoices"]'); await o.click('[data-act="mstep"][data-v="1"]'); await o.click('[data-act="drafts"]'); await o.locator('tr[data-act="invoice"]').click(); await expect(o.locator('#modal')).toContainText('262.50'); await shot(o, '22-draft');
    await o.click('[data-act="issue"]'); await expect(o.locator('#modal')).toContainText('not over'); await o.click('[data-act="issueearly"]'); await expect(o.locator('#mtxt')).toHaveValue(/CLN-0001/); await o.click('.x');
    await o.locator('tr[data-act="invoice"]').click(); await o.click('[data-act="pay"]'); await expect(o.locator('#ya')).toHaveValue('262.5'); await o.locator('#ys').uncheck(); await o.click('[data-act="ysave"]'); await expect(o.locator('tr[data-act="invoice"]')).toContainText('Paid');
    const inv = (await w.api(OWNER, 'data')).invoices[0]; await c.goto(inv.link); await expect(c.locator('main')).toContainText('Paid in full'); await shot(c, '31-customer-invoice');
    await o.click('#nav [data-page="today"]'); await shot(o, '23-today'); await o.click('#nav [data-page="invoices"]'); await o.click('.seg.big [data-page="payments"]'); await shot(o, '24-payments'); await o.click('#nav [data-page="settings"]'); await shot(o, '25-settings'); await o.fill('#gp', 'Sofa cleaning = 175\nCarpet: 90'); await o.click('[data-act="gsave"]');
    await expect.poll(async () => (await w.api(OWNER, 'data')).config.price_list.length).toBe(2); expect((await w.api(OWNER, 'data')).config.roles[SUP]).toBe('supervisor'); expect(e3).toEqual([]);
  } finally { w.stop(); }
});

test('replacements, old bill against new bill, phone layout, and the Classic dashboard tab', async ({ browser }) => {
  const w = await world();
  try {
    await seed(w); const { page, errors } = await open(browser, w, 'cleaning.html', { email: OWNER });
    await page.locator('[data-act="absent"]').first().click(); await page.click('[data-act="absent2"]'); await expect(page.locator('#modal')).toContainText('Ravi P'); await page.click('.mf [data-act="close"]');
    await page.locator('tr[data-act="visit"]').first().click(); await page.click('[data-act="byhand"]'); await page.fill('#hf', '09:00'); await page.fill('#ht', '11:00'); await page.fill('#why', 'Phone broken'); await page.click('[data-act="byhand2"]');
    await expect(page.locator('tr[data-act="visit"]').first()).toContainText('please check'); await page.locator('tr[data-act="visit"]').first().click(); await expect(page.locator('#modal')).toContainText('Phone broken'); await page.click('#modal [data-act="approve"]');
    const { today } = await w.api(OWNER, 'data'), m = today.slice(0, 7); await w.api(OWNER, 'drafts', { period: m }); await page.click('[data-act="more"]'); await page.click('#nav [data-page="reports"]'); await page.locator(`[data-act="month"][data-v="${m}"]`).first().click(); await page.reload(); await page.locator(`[data-act="month"][data-v="${m}"]`).first().click();
    await page.fill('[data-old]', '80'); await page.locator('[data-old]').blur(); await expect(page.locator('#page')).toContainText('was missing from the old bills');
    await page.setViewportSize({ width: 390, height: 844 }); await page.click('#bottom [data-page="today"]'); await shot(page, '40-phone-today'); expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.click('#bottom [data-act="menu"]'); await expect(page.locator('#side')).toBeVisible(); await shot(page, '41-phone-menu'); await page.click('#nav [data-page="schedule"]'); await shot(page, '42-phone-schedule'); expect(errors).toEqual([]);
    const t = await w.sign(OWNER), { page: e } = await open(browser, w, `cleaning.html?embed=1&client=7&token=${encodeURIComponent(t)}`); await expect(e.locator('#tabs')).toContainText('Bills'); await expect(e.locator('#side')).toBeHidden(); await e.click('#tabs [data-page="staff"]'); await expect(e.locator('#page')).toContainText('Overtime'); await shot(e, '43-embed');
    const { page: n } = await open(browser, w, 'cleaning.html', { email: 'other@clean.example' }); await n.click('#nav [data-page="today"]'); await expect(n.locator('#page')).toContainText('No cleaning access yet');
  } finally { w.stop(); }
});

test('Classic dashboard: switching the module on shows the Cleaning tab, which opens the page', async ({ page }) => {
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', r => r.request().url().startsWith('file://') ? (r.request().url().includes('/cleaning.html') ? r.fulfill({ contentType: 'text/html', body: 'cleaning page' }) : r.continue()) : r.abort());
  await page.goto(url('dashboard.html'), { waitUntil: 'load' });
  await page.evaluate(() => { eval("clientRecord={Id:7,cleaning_enabled:'No'};clientId='7';sessionToken='tok'"); window.__p = []; patchClient = async p => { window.__p.push(p); Object.assign(clientRecord, p); }; ensureCleaningEnabledColumn = async () => {}; initCleaningSettings(); });
  expect(await page.evaluate(() => $id('dnCleaningTab').style.display)).toBe('none');
  await page.evaluate(() => { $id('cfgCleaningEnabled').value = 'Yes'; $id('saveCleaningEnabled').click(); });
  await expect.poll(() => page.evaluate(() => $id('dnCleaningTab').style.display)).toBe('');
  expect(await page.evaluate(() => window.__p)).toEqual([{ cleaning_enabled: 'Yes' }]);
  await page.evaluate(() => renderCleaning()); expect(await page.evaluate(() => $id('cleaningFrame').getAttribute('src'))).toBe('cleaning.html?client=7&token=tok&embed=1');
  expect(await page.evaluate(() => [INDUSTRIES.cleaning.label, !!CROSS_SELL_DEFAULTS.cleaning])).toEqual(['Cleaning Management', true]); expect(errors).toEqual([]);
});
