// Fazil Desk phase 4: hotels, contracts and "Find a rate" against the real /fazil routes on SQLite; only NocoDB and login are mocked.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { fdHandleRoute, fdAdminChose } from '../../cloudflare-worker/fazil-routes.js';

const here = path.dirname(fileURLToPath(import.meta.url)), file = f => 'file://' + path.resolve(here, '../' + f), table = /`(CREATE TABLE IF NOT EXISTS ta_properties\([\s\S]*?)`/.exec(readFileSync(path.resolve(here, '../../cloudflare-worker/worker.js'), 'utf8'))[1];
const WORKER = 'https://leadvyne-api-proxy.leadvyne.workers.dev', BOSS = 'fazil@fazil.example', day = n => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
const CLIENT = { Id: 9, client_name: 'fazil.ai', industry: 'travel', authentik_email: BOSS, custom_dashboard: 'fazil-desk', deal_currency: 'INR', ta_table_ids: '{"bookings":"T"}', team_permissions: JSON.stringify({ 'sam@fazil.example': { role: 'agent', modules: ['agency'] }, 'acc@fazil.example': { role: 'agent', modules: ['agency'] } }) };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAIAAAACUFjqAAAAEklEQVR4nGNgSGjAg0alG7ABAH6TV6FjBHScAAAAAElFTkSuQmCC', 'base64');

async function server(me = BOSS) {
  const db = new DatabaseSync(':memory:'), box = new Map(), st = { fail: '', me };
  const prepare = sql => { let a = []; const s = { bind(...x) { a = x; return s; }, async run() { const r = db.prepare(sql).run(...a); return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }; }, async all() { return { results: db.prepare(sql).all(...a) }; }, async first() { return db.prepare(sql).get(...a) || null; } }; return s; };
  const env = { WORKER_BASE_URL: WORKER, DB: { prepare, async batch(l) { const o = []; for (const s of l) o.push(await s.run()); return o; } }, ECOM_CATEGORY_MEDIA: { async put(k, v) { box.set(k, v); }, async get(k) { return box.has(k) ? { body: box.get(k) } : null; }, async delete(k) { box.delete(k); } } };
  const deps = { json: (d, status = 200) => Response.json(d, { status }), requireSession: async () => ({ cid: '9', email: st.me }), getClient: async () => CLIENT, nccLatest: async () => null, properties: async () => db.exec(table), report: (e, t, x) => console.error(x), nc: async () => Response.json({ list: [] }), columns: async () => {} };
  await fdAdminChose(env, 9, 'fazil-desk');
  const api = async (p, o = {}) => { const u = new URL(WORKER + p); if (st.fail && p.includes(st.fail)) return Response.json({ error: 'The database is busy' }, { status: 503 }); return fdHandleRoute(new Request(u, o), env, deps, u); };
  await api('/fazil/session'); db.exec(`INSERT INTO tf_settings (client_id, data_json) VALUES (9, '{"roles":{"acc@fazil.example":"accounts"}}')`);
  const S = { st, db, api, post: async (p, b) => { const w = st.me; st.me = BOSS; try { return await (await api('/fazil/' + p, { method: 'POST', body: JSON.stringify(b) })).json(); } finally { st.me = w; } }, one: s => db.prepare(s).get() };
  S.hotel = async (x = {}) => (await S.post('stays/save', { name: 'Lake Hotel', property_type: 'hotel', location: 'Munnar', currency: 'INR', room_types: 'Deluxe\nSuite', ...x })).id;
  S.deal = async (stay_id, x = {}) => (await S.post('contracts/save', { stay_id, start_date: '2027-01-01', end_date: '2027-12-31', currency: 'INR', rates: [{ room: 'Deluxe', meal: 'breakfast', cost: 4000 }, { room: 'Deluxe', meal: 'breakfast', cost: 5000, day_type: 'weekend' }], dates: [{ from_date: '2027-02-14', reason: 'Festival' }], ...x })).id;
  return S;
}
async function boot(page, S, hash) {
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(me => { localStorage.setItem('lv_session', 't'); localStorage.setItem('lv_me_email', me); }, S.st.me);
  await page.route('**/*', async route => {
    const req = route.request(), u = req.url();
    if (u.startsWith('file://')) return /fazil-\w+\.(html|js)|vendor\/jspdf|twa\.js|lv-impersonate/.test(u) ? route.continue() : route.fulfill({ contentType: 'text/html', body: '<body>embedded' });
    if (!u.startsWith(WORKER)) return route.abort(); const p = u.slice(WORKER.length);
    if (p.startsWith('/fazil/') && p !== '/fazil/home') { const r = await S.api(p, { method: req.method(), headers: { 'content-type': req.headers()['content-type'] || '' }, ...(req.method() === 'POST' ? { body: req.postDataBuffer() } : {}) }); return route.fulfill({ status: r.status, headers: Object.fromEntries(r.headers), body: Buffer.from(await r.arrayBuffer()) }); }
    if (p === '/session/me') return route.fulfill({ json: { client_id: '9', client: CLIENT, email: S.st.me } }); if (p === '/fazil/home') return route.fulfill({ json: { ok: true, to_confirm: {} } });
    if (p.includes('/meta/')) return route.fulfill({ json: { columns: [] } }); return route.fulfill({ json: { list: [] } });
  });
  await page.goto(file('fazil-desk.html') + hash); await expect(page.locator('#app')).toBeVisible(); return errors;
}
const shot = (page, n) => process.env.SHOT && page.waitForTimeout(350).then(() => page.screenshot({ path: process.env.SHOT + n + '.png' }));
const fits = page => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.querySelector('#content').scrollWidth <= innerWidth);

test('a houseboat: its own fields, photos, supplier; dates; change; a busy server keeps what was typed; delete', async ({ page }) => {
  const S = await server(), errors = await boot(page, S, '#stays'), m = page.locator('.modal'), d = page.locator('.drawer'); await expect(page.locator('#page-stays')).toContainText('No hotels yet');
  await page.locator('[data-act=syNew][data-id=houseboat]').first().click(); await expect(m.locator('#f_star_rating')).toHaveCount(0); await m.locator('[data-save]').click(); await expect(m.locator('[data-f=name] .er')).toContainText('Name');
  await m.locator('#f_name').fill('Lake <b>Boat'); await m.locator('#f_location').fill('Alleppey'); await m.locator('#f_supplier').fill('Boat Co'); await m.locator('#f_bedrooms').fill('2'); await m.locator('#f_ac').fill('9 pm to 6 am'); await m.locator('#f_room_types').fill('Premium'); await m.getByText('Full board').click();
  const [c] = await Promise.all([page.waitForEvent('filechooser'), m.locator('[data-addph]').click()]); await c.setFiles([{ name: 'a.png', mimeType: 'image/png', buffer: PNG }, { name: 'b.png', mimeType: 'image/png', buffer: PNG }]); await expect(m.locator('.ph')).toHaveCount(2); await shot(page, 'sy-form');
  S.st.fail = 'stays/save'; await m.locator('[data-save]').click(); await expect(m.locator('[data-err]')).toContainText('busy'); S.st.fail = ''; await m.locator('[data-save]').click();
  await expect(d).toContainText('Lake <b>Boat'); await expect(d).toContainText('9 pm to 6 am'); await expect(d).toContainText('Full board'); const p = S.one('SELECT * FROM ta_properties'); expect(p).toMatchObject({ client_id: '9', property_type: 'houseboat', image_url_3: '' }); expect(p.image_url_2).toMatch(/fazil\/share/); expect(S.one('SELECT name FROM tf_suppliers').name).toBe('Boat Co');
  await d.getByRole('button', { name: 'Add dates' }).click(); await m.locator('#f_how').selectOption('0'); await m.locator('#f_from_date').fill(day(5)); await m.locator('[data-save]').click(); await expect(m.locator('[data-f=units] .er')).toContainText('how many'); await m.locator('#f_units').fill('2'); await m.locator('[data-save]').click(); await expect(d).toContainText('2 available'); await shot(page, 'sy-panel');
  await d.locator('[data-act=syEdit]').click(); await expect(m.locator('.ph')).toHaveCount(2); await expect(m.locator('#f_supplier')).toHaveValue('Boat Co'); await m.locator('#f_name').fill('Lake Boat 2'); await m.locator('[data-save]').click(); await expect(page.locator('.stay')).toContainText('Lake Boat 2'); expect(S.one('SELECT image_url i FROM ta_properties').i).toBe(p.image_url);
  await page.locator('.stay [data-act=syOpen]').first().click(); await d.locator('[data-act=syDel]').click(); await expect(m).toContainText('Lake Boat 2'); await m.locator('[data-yes]').click(); await expect(page.locator('.stay')).toHaveCount(0); expect(errors).toEqual([]);
});

test('a contract: PDF, rates, mistakes beside the field, copy, blackout; then the finder gives each night', async ({ page }) => {
  const S = await server(), id = await S.hotel(), errors = await boot(page, S, '#contracts'), P = page.locator('#page-contract'), rate = i => P.locator('.pkday').nth(i), set = (l, k, v) => l.locator(`[data-c$=".${k}"]`).fill(v);
  await page.locator('[data-act=ctNew]').first().click(); await P.locator('#ctSave').click(); await expect(P.locator('[data-f="b.stay_id"] .er')).toContainText('Choose'); await P.locator('[data-c="b.stay_id"]').selectOption(String(id)); await P.locator('#ctSave').click(); await expect(P.locator('[data-f="b.start_date"] .er')).toContainText('first day');
  await P.locator('[data-c="b.start_date"]').fill('2027-01-01'); await P.locator('[data-c="b.end_date"]').fill('2027-12-31'); await set(rate(0), 'room', 'Deluxe'); await P.locator('#ctSave').click(); await expect(rate(0).locator('[data-f$=".cost"] .er')).toContainText('enter the cost');
  await set(rate(0), 'cost', '4000'); await set(rate(0), 'extra_bed', '800'); await rate(0).getByRole('button', { name: 'Copy' }).click(); await expect(P.locator('.pkday')).toHaveCount(2); await rate(1).locator('[data-c$=".day_type"]').selectOption('weekend'); await set(rate(1), 'cost', '5000');
  await P.getByRole('button', { name: 'Add dates' }).click(); await set(P.locator('.offrow'), 'from_date', '2027-02-14'); await set(P.locator('.offrow'), 'reason', 'Festival <i>');
  const [c] = await Promise.all([page.waitForEvent('filechooser'), P.locator('[data-act=ctPdf]').click()]); await c.setFiles({ name: 'deal.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 a') }); await expect(P.locator('#ctDrop')).toContainText('deal.pdf'); await shot(page, 'ct-edit');
  S.st.fail = 'contracts/save'; await P.locator('#ctSave').click(); await expect(page.locator('.toast', { hasText: 'busy' })).toBeVisible(); S.st.fail = ''; await P.locator('#ctSave').click(); await expect(P.locator('#ctState')).toHaveText('Saved');
  expect(S.one('SELECT COUNT(*) n FROM fd_files').n).toBe(1); expect(S.one('SELECT share_token t FROM fd_files').t || '').toBe(''); expect(S.one('SELECT COUNT(*) n FROM fd_contracts').n).toBe(1); expect(S.one('SELECT COUNT(*) n FROM fd_rates').n).toBe(2);
  await P.getByRole('button', { name: 'Back to contracts' }).click(); const Q = page.locator('#page-contracts'); await expect(Q.locator('.con')).toContainText('2 rates');
  const find = async (a, b) => { await Q.locator('#rf_from').fill(a); await Q.locator('#rf_to').fill(b); await Q.locator('[data-act=rfGo]').click(); }; await Q.locator('#rf_where').fill('munnar'); await Q.locator('#rf_extra_bed').fill('1');
  await find('2027-02-04', '2027-02-06'); await expect(Q.locator('.rate')).toContainText('₹10,600'); await expect(Q.locator('.rate')).toContainText('Rate found'); await Q.locator('.rate summary').click(); await expect(Q.locator('.rate')).toContainText('Weekends only · an extra bed ₹800'); await shot(page, 'ct-find');
  await find('2027-02-13', '2027-02-15'); await expect(Q.locator('.rate')).toContainText('Not available'); await Q.locator('.rate summary').click(); await expect(Q.locator('.rate')).toContainText('Festival <i>');
  await find('2027-12-31', '2028-01-02'); await expect(Q.locator('.rate')).toContainText('Part of it is manual'); await find('2029-01-01', '2029-01-02'); await expect(Q).toContainText('enter the cost yourself'); expect(errors).toEqual([]);
});

test('leaving asks first, the draft comes back, a teammate is not overwritten; the next contract moves the dates; delete', async ({ page }) => {
  const S = await server(), id = await S.hotel(), k = await S.deal(id); await boot(page, S, '#contracts'); const P = page.locator('#page-contract'), open = () => page.locator('.con [data-act=ctOpen]').first().click(), ref = P.locator('[data-c="b.ref"]'); let ask = false; page.on('dialog', d => ask ? d.accept() : d.dismiss());
  await open(); await ref.fill('Mine'); await page.click('#sideNav [data-page=fares]'); await expect(P).toBeVisible(); ask = true; await page.click('#sideNav [data-page=contracts]'); await open(); await expect(ref).toHaveValue(''); await P.locator('[data-act=ctOld]').click(); await expect(ref).toHaveValue('Mine');
  await S.deal(id, { id: k, version: 1, ref: 'Theirs' }); await P.locator('#ctSave').click(); await expect(page.locator('.modal')).toContainText('Someone else saved'); await page.locator('.modal [data-yes]').click(); await expect(ref).toHaveValue('Theirs'); expect(S.one('SELECT ref r FROM fd_contracts').r).toBe('Theirs'); await P.locator('[data-act=ctOldNo]').click();
  await P.locator('[data-act=ctNext]').click(); await expect(P.locator('h1')).toHaveText('New contract'); await expect(P.locator('[data-c="b.start_date"]')).toHaveValue('2028-01-01'); await expect(P.locator('[data-c="b.end_date"]')).toHaveValue('2028-12-31'); await expect(P.locator('.pkday').first().locator('[data-c$=".to_date"]')).toHaveValue('2028-12-31'); await expect(P.locator('.offrow')).toHaveCount(0); await P.locator('#ctSave').click(); await expect(P.locator('#ctState')).toHaveText('Saved'); expect(S.one('SELECT COUNT(*) n FROM fd_contracts').n).toBe(2);
  await P.locator('[data-act=ctDel]').click(); await expect(page.locator('.modal')).toContainText('Lake Hotel'); await page.locator('.modal [data-yes]').click(); await expect(page.locator('.con')).toHaveCount(1);
});

test('sales sees hotels but no contracts or costs; accounts can only read', async ({ page, browser }) => {
  const S = await server('sam@fazil.example'), id = await S.hotel(); await S.deal(id); await boot(page, S, '#contracts'); await expect(page.locator('#page-dashboard')).toBeVisible(); await expect(page.locator('#sideNav [data-page=stays]')).toBeVisible(); await expect(page.locator('#sideNav [data-page=contracts]')).toHaveCount(0); await expect(page.locator('#page-dashboard')).not.toContainText('Contracts');
  await page.click('#sideNav [data-page=stays]'); await page.locator('.stay [data-act=syOpen]').first().click(); await expect(page.locator('.drawer')).toContainText('Lake Hotel'); await expect(page.locator('.drawer')).not.toContainText('ontract');
  const p2 = await browser.newPage(); S.st.me = 'acc@fazil.example'; await boot(p2, S, '#contracts'); await expect(p2.locator('[data-act=ctNew]')).toHaveCount(0); await p2.locator('.con [data-act=ctOpen]').first().click(); await expect(p2.locator('#page-contract .pkday').first().locator('[data-c$=".cost"]')).toBeDisabled(); await expect(p2.locator('#ctSave')).toHaveCount(0); await p2.close();
});

test('home shows contracts that end soon; phone width', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 }); const S = await server(), id = await S.hotel(); await S.deal(id, { start_date: day(-9), end_date: day(20), dates: [] }); await S.deal(id, { start_date: day(-9), end_date: day(200), dates: [] }); const b = await S.hotel({ name: 'Boat', property_type: 'houseboat', supplier: 'Boat Co' }); await S.deal(b, { start_date: day(-9), end_date: day(45), dates: [], rates: [{ room: 'Premium', cost: 9000 }, { room: 'Premium', cost: 5000, trip: 'day' }] });
  const errors = await boot(page, S, ''); const H = page.locator('#page-dashboard'); await expect(H).toContainText('In 30 days: 0 · In 60 days: 1'); await expect(H).toContainText(/Ends in 4[45] days/); await H.locator('[data-act=ctOpen]').click(); await expect(page.locator('#page-contract .pkday')).toHaveCount(2); await expect(page.locator('#page-contract')).toContainText('Day cruise'); expect(await fits(page)).toBe(true); await shot(page, 'm-ct');
  for (const p of ['contracts', 'stays']) { await page.evaluate(x => { location.hash = ''; go(x); }, p); await expect(page.locator('#page-' + p)).toContainText('Lake Hotel'); expect(await fits(page), p).toBe(true); await shot(page, 'm-' + p); }
  await page.evaluate(() => go('contracts')); await page.locator('#rf_trip').selectOption('day'); await page.locator('#rf_from').fill(day(3)); await page.locator('[data-act=rfGo]').click(); await expect(page.locator('.rate')).toHaveCount(1); await expect(page.locator('.rate')).toContainText('₹5,000'); expect(await fits(page)).toBe(true); expect(errors).toEqual([]);
});
