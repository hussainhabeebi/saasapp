// Travel Agency dashboard (frontend/travel-skin.html + .js), every request mocked. The chat flow switch
// itself is in cloudflare-worker/custom-dashboard.test.js.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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
async function boot(page, { me = OWNER, extra = {}, style = 'airindia', leadsDown = 0, hash = '' } = {}) {
  const calls = [], errors = []; let st = style, down = leadsDown;
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(me => { localStorage.setItem('lv_session', 't'); localStorage.setItem('lv_me_email', me); window.open = u => { window.opened = u; }; }, me);
  await page.route('**/*', async route => {
    const req = route.request(), u = req.url();
    if (u.startsWith('file://')) return /travel-skin\.(html|js)|dashboard-skins\.js|twa\.js|lv-impersonate\.js/.test(u) ? route.continue() : route.fulfill({ contentType: 'text/html', body: '<!DOCTYPE html><body>embedded<script>window.got=[];addEventListener("message",e=>got.push(e.data))</script></body>' });
    if (!u.startsWith(WORKER)) return route.abort();
    const p = u.slice(WORKER.length), body = req.postData() ? JSON.parse(req.postData()) : null;
    calls.push({ m: req.method(), p, body });
    if (p === '/session/me') return route.fulfill({ json: { client_id: '7', client: client(extra), email: me } });
    if (p === '/live-travel/travel-settings') { if (body) st = body.lt_chat_style; return route.fulfill({ json: { lt_chat_style: st } }); }
    if (p.startsWith('/live-travel/airindia/report')) return route.fulfill({ json: report });
    if (p.startsWith('/nocodb/api/v2/meta/')) return route.fulfill({ json: { columns: ['Id', 'Name', 'Phone', 'Owner', 'SharedWith', 'Date', 'Stage', 'QualAnswers', 'LastMsgAt', 'LastCustomerMsgAt', 'TravelStatus', 'TravelFollowUpAt'].map(title => ({ title })) } });
    if (p.includes('/tables/mtrips/')) return route.fulfill({ json: { list: TRIPS } });
    if (p.startsWith('/nocodb/') && req.method() === 'GET') return down-- > 0 ? route.fulfill({ status: 503, json: { error: 'database busy' } }) : route.fulfill({ json: { list: LEADS() } });
    return route.fulfill({ json: { ok: true } });
  });
  await page.goto(file('travel-skin.html') + hash);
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
  await boot(page, { leadsDown: 1 });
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

// Leads API with a held full read, a change list and rows by Id, on top of boot()'s other answers.
async function bootLeads(page, { rows, hold = false, me = OWNER, extra = {}, hash = '' }) {
  const st = { rows, changed: [], removed: [], reads: [], since: [], saved: false, release: null };
  const gate = hold ? new Promise(r => { st.release = r; }) : null;
  await page.addInitScript(me => { localStorage.setItem('lv_session', 't'); localStorage.setItem('lv_me_email', me); }, me);
  await page.route('**/*', async route => {
    const req = route.request(), u = new URL(req.url()), p = u.pathname, json = (j, headers) => route.fulfill({ json: j, headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': '*', 'Access-Control-Allow-Headers': 'authorization, content-type', 'Access-Control-Expose-Headers': '*', ...headers } });
    if (u.protocol === 'file:') return /travel-skin\.(html|js)|dashboard-skins\.js|twa\.js|lv-impersonate\.js/.test(p) ? route.continue() : route.fulfill({ contentType: 'text/html', body: '<!DOCTYPE html><body>embedded' });
    if (!req.url().startsWith(WORKER)) return route.abort();
    if (p === '/session/me') return json({ client_id: '7', client: client(extra), email: me });
    if (p === '/live-travel/travel-settings') return json({ lt_chat_style: 'flyindo' });
    if (p === '/leads/changes') { const s = u.searchParams.get('since'); if (!s) return json({ cursor: 'c0' }); st.since.push(s); return json({ cursor: 'c' + st.since.length, changed: st.changed, removed: st.removed }); }
    if (p.includes('/meta/')) return json({ columns: ['Id', 'Name', 'Phone', 'Owner', 'Date', 'Stage', 'TravelStatus', 'TravelStatusAt', 'TravelStatusBy', 'TravelStatusLog'].map(title => ({ title })) });
    if (p.includes('/tables/mtrips/')) return json({ list: TRIPS });
    if (p.includes('/records') && req.method() === 'GET') {
      const w = u.searchParams.get('where'), off = Number(u.searchParams.get('offset') || 0), lim = Number(u.searchParams.get('limit')), ids = w.match(/Id,in,([\d,]+)/)?.[1].split(',').map(Number);
      const list = (ids ? st.rows.filter(l => ids.includes(l.Id)) : st.rows.slice(off, off + lim)).map(l => ({ ...l }));   // as it was when asked
      st.reads.push(ids ? 'ids:' + ids : 'all:' + off);
      if (!ids && off && gate) await gate;
      return json({ list }, st.saved ? { 'x-lv-offline': '1' } : {});
    }
    return json({ ok: true });
  });
  await page.goto(file('travel-skin.html') + hash);
  await expect(page.locator('#app')).toBeVisible();
  return st;
}
const many = n => Array.from({ length: n }, (_, i) => ({ Id: n - i, Name: 'Lead ' + (n - i), Phone: '9715' + (n - i), Date: day(0), Stage: '', TravelStatus: 'quote_sent' }));

test('opens before the leads are in: … instead of a wrong number, newest enquiries first, and an edit made meanwhile is kept', async ({ page }) => {
  const st = await bootLeads(page, { rows: many(1500), hold: true });
  await expect(kpi(page, 'Quote sent')).toContainText('…');
  await expect(kpi(page, 'New trip requests')).toContainText('1');          // trips are not held up by the leads
  await nav(page, 'pipeline');
  await expect(page.locator('#page-pipeline [data-loading]')).toContainText('Older ones are still loading');
  await page.fill('#pfQ', 'Lead 1500');
  await expect(page.locator('.lc')).toHaveCount(1);
  await page.evaluate(() => setStatus(1500, 'negotiating')).then(ok => expect(ok).toBe(true));   // saved while the old rows are still on their way
  await page.locator('#pfQ').focus(); st.release();
  await expect(page.locator('#page-pipeline [data-loading]')).toHaveCount(0);
  await expect(page.locator('#pfQ')).toHaveValue('Lead 1500'); await expect(page.locator('#pfQ')).toBeFocused();
  await expect(page.locator('.col[data-col="negotiating"]')).toContainText('Lead 1500');
  expect(await page.evaluate(() => leads.length + ' ' + leads.filter(l => l.Id && l.Name && l.Phone).length)).toBe('1500 1500');
  await nav(page, 'dashboard'); await expect(kpi(page, 'Quote sent')).toContainText('1499');
  expect(st.reads).toEqual(['all:0', 'all:300', 'all:1300']);
});

test('a refresh reads only the leads that changed; new ones appear, removed ones leave', async ({ page }) => {
  const st = await bootLeads(page, { rows: many(5) });
  await expect(kpi(page, 'Quote sent')).toContainText('5');
  st.rows = [{ Id: 6, Name: 'New one', Phone: '97156', Date: day(0), Stage: '', TravelStatus: 'quote_sent' }, ...st.rows.filter(l => l.Id !== 1).map(l => l.Id === 2 ? { ...l, TravelStatus: 'payment_pending' } : l)];
  st.changed = [2, 6]; st.removed = [1]; st.reads.length = 0;
  await page.evaluate(() => refresh(true));
  expect(st.reads).toEqual(['ids:2,6']);
  expect(await page.evaluate(() => leads.map(l => l.Id))).toEqual([6, 5, 4, 3, 2]);
  await expect(kpi(page, 'Payment pending')).toContainText('1');
  st.changed = []; st.removed = []; st.reads.length = 0;
  await page.evaluate(() => refresh(true));
  expect(st.reads).toEqual([]); expect(st.since).toEqual(['c0', 'c1']);
  // The device's older copy (server slow) is not taken as the new state: the same changes are asked for again.
  st.changed = [3]; st.saved = true; await page.evaluate(() => refresh(true));
  st.saved = false; st.rows = st.rows.map(l => l.Id === 3 ? { ...l, TravelStatus: 'negotiating' } : l); await page.evaluate(() => refresh(true));
  expect(st.since).toEqual(['c0', 'c1', 'c2', 'c2']);
  expect(await page.evaluate(() => findLead(3).TravelStatus)).toBe('negotiating');
});

test('a light refresh never shows a teammate a lead that is not theirs', async ({ page }) => {
  const st = await bootLeads(page, { rows: many(3).map(l => ({ ...l, Owner: STAFF })), me: STAFF });
  await expect(kpi(page, 'Quote sent')).toContainText('3');
  st.rows = [{ ...st.rows[0], Id: 9, Owner: OWNER }, { ...st.rows[0], Owner: OWNER }, ...st.rows.slice(1)]; st.changed = [9, 3];
  await page.evaluate(() => refresh(true));
  expect(await page.evaluate(() => leads.map(l => l.Id))).toEqual([2, 1]);
});

test('modules open from the device copy and refresh quietly when newer data arrives, not while in use', async ({ page }) => {
  await boot(page);
  for (const p of ['trips', 'live', 'proposals', 'campaigns', 'chatstyle', 'inbox']) { await nav(page, p); const src = await page.locator('#frames iframe.on').getAttribute('src'); expect(src.match(/fcframe=1/g)).toHaveLength(1); }
});

test('an open module refreshes when newer data arrives, but not while someone is typing in it', async ({ page }) => {
  // On a real web address: the skin looks inside the module, which file:// pages do not allow.
  await boot(page);
  await page.route('http://skin.test/**', route => { const f = new URL(route.request().url()).pathname.slice(1);
    return /^(travel-skin|dashboard-skins|twa|lv-impersonate)\./.test(f) ? route.fulfill({ path: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../' + f) }) : route.fulfill({ contentType: 'text/html', body: '<!DOCTYPE html><input id="i">' }); });
  await page.goto('http://skin.test/travel-skin.html'); await expect(page.locator('#app')).toBeVisible();
  await nav(page, 'proposals');
  await page.frameLocator('#frames iframe.on').locator('#i').waitFor(); const f = page.frames().find(x => /proposals\.html/.test(x.url()));
  await f.evaluate(() => { window.mark = 1; document.getElementById('i').focus(); });
  const changed = () => page.evaluate(u => dataChanged(u), f.url()), mark = () => f.evaluate(() => window.mark).catch(() => 'loading');
  await changed(); await page.waitForTimeout(1600); expect(await mark()).toBe(1);
  await f.evaluate(() => document.getElementById('i').blur()); await changed();
  await expect.poll(mark).toBeUndefined();
});
