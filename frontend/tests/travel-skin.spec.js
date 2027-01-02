// Travel Agency dashboard (frontend/travel-skin.html + .js), every request mocked. The chat flow switch
// itself is in cloudflare-worker/custom-dashboard.test.js.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';

const file = f => 'file://' + path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../' + f);
const WORKER = 'https://leadvyne-api-proxy.leadvyne.workers.dev';
const OWNER = 'owner@trips.example', STAFF = 'riya@trips.example';
const day = n => { const d = new Date(Date.now() + n * 864e5); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const client = x => ({ Id: 7, client_name: 'My Trips', industry: 'travel', authentik_email: OWNER, team_names: JSON.stringify({ [STAFF]: 'Riya' }), team_permissions: '{}', custom_dashboard: 'travel-agency', deal_currency: 'AED', ta_table_ids: '{"bookings":"mtrips"}', ...x });
const LEADS = () => [
  { Id: 41, Name: 'Anu <img src=x onerror=window.xss=1>', Phone: '971500000001', Date: day(0), Stage: '', LastCustomerMsgAt: new Date().toISOString(), LastMsgAt: new Date().toISOString(), QualAnswers: JSON.stringify({ origin: 'Dubai', destination: 'Kochi', travel_date: day(9), adults: '2', children: '1' }) },
  { Id: 42, Name: 'Chitra', Phone: '971500000002', Owner: STAFF, Stage: 'human_handover', Date: day(-2), TravelStatus: 'quote_sent' },
  { Id: 43, Name: 'Dev', Phone: '971500000003', Owner: OWNER, Stage: '', Date: day(-3), TravelStatus: 'follow_up_pending', TravelFollowUpAt: day(-1) },
  { Id: 44, Name: 'Eli', Phone: '971500000004', Stage: 'won', Date: day(-9), TravelStatus: 'new' }];
const TRIPS = [
  { Id: 1, client_name: 'Eli', client_phone: '+971 50 000 0004', package_name: 'Georgia', departure_date: day(4), pax: 2, currency: 'AED', sell_price: 5000, deposit: 2000, status: 'confirmed' },
  { Id: 2, client_name: 'Fay', client_phone: '971500000009', destination: 'Bali', departure_date: day(6), pax: 1, currency: 'USD', sell_price: 900, deposit: 0, status: 'advance_paid' },
  { Id: 3, client_name: 'Gus', destination: 'Baku', pax: 1, sell_price: 700, status: 'requested' }];
const report = { days: 7, funnel: [{ step: 'menu', label: 'Menu opened', n: 40, pct: 100 }, { step: 'booked', label: 'Booked', n: 4, pct: 10 }], unanswered: [{ id: 1, question: 'Do you have <b>eSIM</b>?', count: 3 }] };
async function boot(page, { me = OWNER, extra = {}, style = 'airindia', leadsDown = 0, hash = '', slow = {}, site = '', copies = null } = {}) {
  const calls = [], errors = []; let st = style, down = leadsDown;
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(me => { localStorage.setItem('lv_session', 't'); localStorage.setItem('lv_me_email', me); window.open = u => { window.opened = u; }; }, me);
  await page.route('**/*', async route => {
    const req = route.request(), u = req.url();
    if (u.startsWith('file://')) return /travel-skin\.(html|js)|dashboard-skins\.js|twa\.js|lv-impersonate\.js/.test(u) ? route.continue() : route.fulfill({ contentType: 'text/html', body: '<!DOCTYPE html><body>embedded<script>window.got=[];addEventListener("message",e=>got.push(e.data))</script></body>' });
    // site: a web address, because Chromium can lose a file:// page's localStorage on reload.
    if (site && u.startsWith(site)) { const f = new URL(u).pathname.slice(1); return /^(travel-skin|dashboard-skins|twa|lv-impersonate)\.(html|js)$/.test(f) ? route.fulfill({ contentType: f.endsWith('js') ? 'text/javascript' : 'text/html', body: fs.readFileSync(fileURLToPath(file(f)), 'utf8') }) : route.fulfill({ contentType: 'text/html', body: '<p>x</p>' }); }
    if (!u.startsWith(WORKER)) return route.abort();
    const p = u.slice(WORKER.length), body = req.postData() ? JSON.parse(req.postData()) : null;
    calls.push({ m: req.method(), p, body });
    for (const k in slow) if (p.includes(k) && slow[k]) await new Promise(r => setTimeout(r, slow[k]));
    if (p === '/session/me') return route.fulfill({ json: { client_id: '7', client: client(extra), email: me } });
    if (p === '/live-travel/travel-settings') { if (body) st = body.lt_chat_style; return route.fulfill({ json: { lt_chat_style: st } }); }
    if (p.startsWith('/live-travel/airindia/report')) return route.fulfill({ json: report });
    if (p.startsWith('/nocodb/api/v2/meta/')) return route.fulfill({ json: { columns: ['Id', 'Name', 'Phone', 'Owner', 'SharedWith', 'Date', 'Stage', 'QualAnswers', 'LastMsgAt', 'LastCustomerMsgAt', 'TravelStatus', 'TravelStatusLog', 'TravelFollowUpAt', 'UpdatedAt'].map(title => ({ title })) } });
    if (p.includes('/tables/mtrips/')) return route.fulfill({ json: { list: TRIPS } });
    const copy = copies && req.headers()['x-nc-copy-first'] === '1' && p.includes('/records');
    if (copy) return route.fulfill({ json: { list: p.includes('mtrips') ? TRIPS : p.includes('offset=0') ? copies : [] }, headers: { 'x-nc-stale': '1', 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-expose-headers': 'x-nc-stale' } });
    for (const k in slow) if (k.startsWith('live:') && p.includes(k.slice(5))) await new Promise(r => setTimeout(r, slow[k]));
    if (/[?&]offset=[1-9]/.test(p) && p.startsWith('/nocodb/')) return route.fulfill({ status: 422, json: { error: 'invalid offset' } });
    if (p.startsWith('/nocodb/') && req.method() === 'GET') return down-- > 0 ? route.fulfill({ status: 503, json: { error: 'database busy' } }) : route.fulfill({ json: { list: LEADS() } });
    return route.fulfill({ json: { ok: true } });
  });
  await page.goto((site ? site + 'travel-skin.html' : file('travel-skin.html')) + hash);
  await expect(page.locator('#app')).toBeVisible();
  return { calls, errors };
}
const nav = (page, p) => page.click(`#sideNav [data-page="${p}"]`);
const kpi = (page, t) => page.locator('.kpi', { hasText: t });
const patches = calls => calls.filter(c => c.m === 'PATCH').map(c => c.body);

test('dashboard: enquiries, trips, money per currency, the bot week; customer text is never run', async ({ page }) => {
  const { errors } = await boot(page);
  await expect(kpi(page, 'Waiting for our reply')).toContainText('1');
  await expect(kpi(page, 'Follow-ups due')).toContainText('1 overdue');
  await expect(kpi(page, 'New trip requests')).toContainText('1');
  await expect(kpi(page, 'Balance to collect')).toContainText('3,000');   // confirmed trip only owes its rest
  await expect(kpi(page, 'Balance to collect')).toContainText('900');     // USD is not added to AED
  await expect(page.locator('#botWeek')).toContainText('Menu opened');
  await expect(page.locator('#botSkipped')).toContainText('Do you have <b>eSIM</b>?');
  await expect(page.locator('#page-dashboard')).not.toContainText('Use the Airindia flow');
  for (const p of ['pipeline', 'followups']) { await nav(page, p); await expect(page.locator('#page-' + p + ' h1')).toBeVisible(); }
  expect(await page.evaluate(() => window.xss)).toBeUndefined(); expect(errors).toEqual([]);
});

test('every travel module and settings page opens inside; the shared pages are moved, not reloaded', async ({ page }) => {
  await boot(page, { extra: { umrah_ops_enabled: 'Yes', accounting_enabled: 'Yes' } });
  const want = { inbox: /chats\.html.*skin=travel/, trips: /tab=bookings/, quotes: null, live: /live-travel-agency\.html(?!.*only=)/, travellers: /profiles/, umrahops: /umrah-ops/, packages: null, pkgpro: null, visas: null, umrah: null, groupfares: null, specialfares: null, properties: null, cars: null, services: null, attestation: null, finance: null, accounts: /travel-accounts/, accounting: /accounting\.html/, campaigns: /view=campaigns/, proposals: /proposals/, calendar: /meetings-calendar/, gensettings: /dashboard\.html\?classic=1&setonly=1&page=settings/, chatstyle: /live-travel-agency\.html.*only=settings&tab=chatstyle/, tamodules: null };
  for (const [p, src] of Object.entries(want)) { await nav(page, p); await expect(page.locator('#frames iframe.on')).toHaveAttribute('src', src || /travel-agency\.html.*shell=travel/); }
  await nav(page, 'wamenu'); await nav(page, 'visas');
  const got = t => page.frames().find(f => t.test(f.url())).evaluate(() => window.got);
  await expect.poll(async () => (await got(/only=settings/)).at(-1)).toEqual({ type: 'lt:goto', tab: 'whatsapp' });
  await expect.poll(async () => (await got(/shell=travel/)).at(-1)).toEqual({ type: 'ta:goto', page: 'visas' });
  await expect(page.locator('#frames iframe[src*="shell=travel"]')).toHaveCount(1);
});

test('enquiries: a move saves the same fields as the Status Board; lost asks why; a follow-up asks when', async ({ page }) => {
  await page.setViewportSize({ width: 2400, height: 900 });
  const { calls } = await boot(page, { hash: '#pipeline' });
  const col = k => page.locator(`.col[data-col="${k}"]`);
  await expect(col('new')).toContainText('Dubai → Kochi'); await expect(col('new')).toContainText('3 pax');
  await expect(col('booking_closed')).toContainText('Eli');               // Stage won wins over the status
  await col('quote_sent').locator('select').selectOption('payment_pending');
  await expect.poll(() => patches(calls)[0]).toMatchObject({ Id: 42, TravelStatus: 'payment_pending', TravelStatusBy: OWNER });
  expect(JSON.parse(patches(calls)[0].TravelStatusLog)[0]).toMatchObject({ from: 'quote_sent', to: 'payment_pending' });
  await col('new').locator('select').selectOption('lost');
  await page.locator('.modal-bg select').selectOption('Visa issue'); await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(() => patches(calls)[1]).toMatchObject({ Id: 41, TravelStatus: 'lost', Stage: 'lost', TravelLostReason: 'Visa issue' });
  await col('booking_closed').locator('select').selectOption('follow_up_pending');
  await page.locator('.modal-bg input[type=date]').fill(day(3)); await page.getByRole('button', { name: 'Save follow-up' }).click();
  await expect.poll(() => patches(calls)[2]).toMatchObject({ Id: 44, TravelStatus: 'follow_up_pending', TravelFollowUpAt: day(3), Stage: 'new' });
});

test('an enquiry shows its trips; Create trip opens Trips with the customer filled in', async ({ page }) => {
  await boot(page, { hash: '#pipeline' });
  await page.locator('.lc', { hasText: 'Eli' }).locator('b').click();
  await expect(page.locator('.overlay')).toContainText('Georgia');
  await page.locator('.overlay [data-act=newTrip]').click();
  const src = new URL(await page.locator('#frames iframe.on').getAttribute('src'), 'file:///');
  expect(JSON.parse(src.searchParams.get('open'))).toEqual({ name: 'Eli', phone: '971500000004' });
});

test('another chat style is kept, with one button to use the Airindia flow', async ({ page }) => {
  const { calls } = await boot(page, { style: 'flyindo' });
  await expect(page.locator('#page-dashboard .notice')).toContainText('Flyindo');
  await page.click('[data-act=useFlow]');
  await expect(page.locator('#sideFoot')).toContainText('Airindia'); await expect(page.locator('#botWeek')).toBeVisible();
  expect(calls.find(c => c.m === 'PUT').body).toEqual({ lt_chat_style: 'airindia' });
});

test('a teammate without the travel module sees only their own work and no settings', async ({ page }) => {
  await boot(page, { me: STAFF, extra: { team_permissions: JSON.stringify({ [STAFF]: { role: 'agent', modules: ['chats', 'leads'] } }) } });
  await expect(page.locator('#sideNav [data-page=inbox]')).toBeVisible();
  for (const p of ['trips', 'visas', 'gensettings', 'chatstyle', 'accounting']) await expect(page.locator(`#sideNav [data-page=${p}]`)).toHaveCount(0);
  await nav(page, 'pipeline'); await expect(page.locator('.board')).toContainText('Chitra'); await expect(page.locator('.board')).not.toContainText('Dev');
});

test('enquiries that cannot be loaded are reported, not shown as zero without a word', async ({ page }) => {
  await boot(page, { leadsDown: 2 }   /* the saved copy and the live answer */);
  await expect(page.locator('#loadBanner')).toContainText('enquiries (database busy)');
  await page.click('#loadBanner button'); await expect(page.locator('#loadBanner')).toBeHidden();
  await expect(kpi(page, 'Follow-ups due')).toContainText('1');
});

test('phone: nothing scrolls sideways and every section is under More', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await boot(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.click('#bottomNav [data-more]'); await expect(page.locator('#moreSheet')).toContainText('Travel Chat Style');
});

test('Travel Chat Style opens on its own, without the Live Agency menu', async ({ page }) => {
  await page.route('**/*', route => { const u = route.request().url();
    if (u.startsWith('file://')) return route.continue();
    if (u.endsWith('/live-travel/bootstrap')) return route.fulfill({ json: { suppliers: [], searches: [], quotes: [], bookings: [], service_requests: [], wallet: [], wallet_entries: [], agents: [], commissions: [], currency_settings: { default_currency: 'AED' }, supported_currencies: ['AED'] } });
    if (u.endsWith('/live-travel/travel-settings')) return route.fulfill({ json: { lt_chat_style: 'airindia' } });
    return route.fulfill({ status: 404, json: { error: 'none' } }); });
  await page.goto(file('live-travel-agency.html') + '?client=7&token=t&embed=1&only=settings&tab=chatstyle');
  await expect(page.locator('#main')).toContainText('Airindia');
  await expect(page.locator('#nav')).toBeHidden(); await expect(page.locator('.top')).toBeHidden();
});

test('a click in the page or inside a module folds the side menu to icons; it opens on hover only', async ({ page }) => {
  await boot(page);
  const w = () => page.locator('aside').evaluate(a => Math.round(a.getBoundingClientRect().width));
  await page.mouse.move(800, 600); expect(await w()).toBe(252);
  await nav(page, 'inbox'); expect(await w()).toBe(252);                    // choosing a page is not a click in it
  await page.frameLocator('#frames iframe.on').locator('body').click();
  await expect.poll(w).toBe(65);
  const left = () => page.locator('.main').evaluate(m => Math.round(m.getBoundingClientRect().left));
  await expect.poll(left).toBe(65);
  await page.locator('aside').hover(); await expect.poll(w).toBe(252); expect(await left()).toBe(65);   // opens over the page
  await nav(page, 'dashboard'); await page.mouse.move(800, 600); await expect.poll(w).toBe(65);
  await page.reload(); await expect(page.locator('#app')).toBeVisible(); await page.mouse.move(800, 600); await expect.poll(w).toBe(65);
  if (process.env.SHOT) { await page.screenshot({ path: process.env.SHOT + 'a.png' }); await page.locator('aside').hover(); await page.waitForTimeout(400); await page.screenshot({ path: process.env.SHOT + 'b.png' }); }
});

test('the page opens before the enquiries arrive, and shows … rather than 0 meanwhile', async ({ page }) => {
  await boot(page, { slow: { 'mvg6rcw0ia5qqrx/records': 2500 } });
  await expect(kpi(page, 'Waiting for our reply')).toContainText('…', { timeout: 1500 });
  await expect(kpi(page, 'New trip requests')).toContainText('1', { timeout: 1500 });
  await expect(kpi(page, 'Waiting for our reply')).toContainText('1');
});

test('the second visit opens from the device copy while the server is still answering; signing out removes it', async ({ page }) => {
  const slow = {}; await boot(page, { slow, site: 'https://app.test/' });
  await expect(kpi(page, 'Waiting for our reply')).toContainText('1'); await page.waitForTimeout(1200);   // copy saved
  slow['/session/me'] = 4000; await page.reload();
  await expect(kpi(page, 'Waiting for our reply')).toContainText('1', { timeout: 2000 });
  slow['/session/me'] = 0; await page.click('#meBtn'); await page.click('[data-act=logout]'); await page.waitForURL(/logout=1/);
  expect(await page.evaluate(async () => [(await indexedDB.databases()).filter(d => d.name === 'lv-tskin').length, localStorage.getItem('lv_skin_page')])).toEqual([0, null]);
});

test('a save made while enquiries are loading is not undone by the older answer', async ({ page }) => {
  await page.setViewportSize({ width: 2400, height: 900 });
  const slow = {}, { calls } = await boot(page, { hash: '#pipeline', slow });
  await expect(page.locator('.col[data-col=quote_sent]')).toContainText('Chitra');
  slow['sort='] = 900; const n = calls.length; await page.click('#btnRefresh');
  await page.locator('.col[data-col=quote_sent] select').selectOption('payment_pending');
  await expect.poll(() => patches(calls).length).toBe(1);
  await expect(page.locator('.col[data-col=payment_pending]')).toContainText('Chitra');
  await expect.poll(() => calls.slice(n).filter(c => c.p.includes('sort=-Id')).length).toBeGreaterThan(2);   // asked again after the save
});

test('dashboard.html goes straight to this dashboard, except when the address asks for something', async ({ page }) => {
  await page.route('**/*', route => route.request().url().startsWith('file://') ? (/dashboard\.html/.test(route.request().url()) ? route.continue() : route.fulfill({ contentType: 'text/html', body: '<p>x</p>' })) : route.abort());
  await page.addInitScript(() => { localStorage.setItem('lv_session', 't'); localStorage.setItem('lv_cid', '7'); if (!localStorage.getItem('lv_skin_page')) localStorage.setItem('lv_skin_page', '7|travel-skin.html'); });
  await page.goto(file('dashboard.html')).catch(() => {}); await page.waitForURL(/travel-skin\.html/);
  await page.goto(file('dashboard.html') + '?classic=1', { waitUntil: 'commit' }); await page.waitForTimeout(500); expect(page.url()).toContain('dashboard.html?classic=1');
});

test('a big bot flow is read once, not for every enquiry on every redraw', async ({ page }) => {
  const flow_json = JSON.stringify({ travelStages: [{ key: 'new', label: 'Fresh lead' }, { key: 'c_vip', label: 'VIP' }], nodes: ['BIGFLOW'] });
  await page.addInitScript(() => { const p = JSON.parse; window.flowReads = 0; JSON.parse = (t, r) => { if (typeof t === 'string' && t.startsWith('{"travelStages"')) window.flowReads++; return p(t, r); }; });
  await boot(page, { extra: { flow_json }, hash: '#pipeline' });
  await expect(page.locator('.col[data-col=new]')).toContainText('Fresh lead'); await expect(page.locator('.col[data-col=c_vip]')).toContainText('VIP');
  expect(await page.evaluate(() => { for (let i = 0; i < 5; i++) render(); return window.flowReads; })).toBe(1);
  await page.evaluate(() => { clientRecord.flow_json = '{"travelStages":[{"key":"new","label":"Renamed"}]}'; render(); });   // changed settings still show
  await expect(page.locator('.col[data-col=new]')).toContainText('Renamed');
});

test('first visit: the server\'s saved copy is shown at once and replaced by the live answer', async ({ page }) => {
  await boot(page, { copies: [{ Id: 41, Name: 'Old name', Phone: '1', Stage: '' }], slow: { 'live:sort=-Id': 2500 }, hash: '#pipeline' });
  await expect(page.locator('.board')).toContainText('Old name', { timeout: 1500 });
  await expect(page.locator('.board')).toContainText('Chitra'); await expect(page.locator('.board')).not.toContainText('Old name');
});

test('the Inbox loads in the background, so it opens without loading again', async ({ page }) => {
  await boot(page);
  const chats = page.locator('#frames iframe[src*="chats.html"]');
  await expect(chats).toHaveCount(1, { timeout: 9000 }); await expect(chats).toBeHidden();
  await nav(page, 'inbox'); await expect(chats).toBeVisible(); await expect(chats).toHaveCount(1);
});
