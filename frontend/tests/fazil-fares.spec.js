// Fazil Desk phase 3: the Fares screen against the real /fazil routes on SQLite; only NocoDB and login are mocked.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { fdHandleRoute, fdAdminChose } from '../../cloudflare-worker/fazil-routes.js';

const file = f => 'file://' + path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../' + f);
const WORKER = 'https://leadvyne-api-proxy.leadvyne.workers.dev', ME = 'fazil@fazil.example', DAY = 864e5;
const CLIENT = { Id: 9, client_name: 'fazil.ai', industry: 'travel', authentik_email: ME, custom_dashboard: 'fazil-desk', deal_currency: 'AED', ta_table_ids: '{"bookings":"T","group_fares":"G","special_fares":"S"}' };
const day = n => new Date(Date.now() + n * DAY).toISOString().slice(0, 10), pdf = n => ({ name: n + '.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 ' + n) });

async function server() {
  const db = new DatabaseSync(':memory:'), box = new Map(), rows = { G: [], S: [], T: [], L: [{ Id: 41, Name: 'Aisha <i>K</i>', Phone: '971500000001', ConversationID: '77' }] }, st = { n: 0, sent: 0, fail: '' };
  const prepare = sql => { let a = []; const s = { bind(...x) { a = x; return s; }, async run() { return { meta: { changes: Number(db.prepare(sql).run(...a).changes) } }; }, async all() { return { results: db.prepare(sql).all(...a) }; }, async first() { return db.prepare(sql).get(...a) || null; } }; return s; };
  const env = { WORKER_BASE_URL: WORKER, DB: { prepare, async batch(l) { const o = []; for (const s of l) o.push(await s.run()); return o; } }, ECOM_CATEGORY_MEDIA: { async put(k, v) { box.set(k, v); }, async get(k) { return box.has(k) ? { body: box.get(k) } : null; }, async delete(k) { box.delete(k); } } };
  const nc = async (e, p, { method = 'GET', body } = {}) => { const t = rows[p.split('/')[3]] || [], i = t.findIndex(r => r.Id === body?.Id); if (method === 'POST') { const Id = ++st.n; t.push({ Id, ...body }); return Response.json({ Id }); } if (method === 'PATCH') Object.assign(t[i], body); if (method === 'DELETE') t.splice(i, 1); const id = /\(Id,eq,(\d+)/.exec(p)?.[1]; return Response.json({ list: id ? t.filter(r => r.Id === +id) : t }); };
  const deps = { json: (d, status = 200) => Response.json(d, { status }), requireSession: async () => ({ cid: '9', email: ME }), getClient: async () => CLIENT, nccLatest: async () => null, nc, columns: async () => {} };
  await fdAdminChose(env, 9, 'fazil-desk');
  const api = async (p, o = {}) => { const u = new URL(WORKER + p); if (st.fail && p.includes(st.fail)) return Response.json({ error: 'The database is busy' }, { status: 503 }); return fdHandleRoute(new Request(u, o), env, deps, u); };
  return { rows, st, db, api, post: async (p, b) => (await api('/fazil/' + p, { method: 'POST', body: JSON.stringify(b) })).json() };
}
async function boot(page, S, hash = '#fares') {
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(me => { localStorage.setItem('lv_session', 't'); localStorage.setItem('lv_me_email', me); }, ME);
  await page.route('**/*', async route => {
    const req = route.request(), u = req.url();
    if (u.startsWith('file://')) return /fazil-\w+\.(html|js)|vendor\/jspdf|twa\.js|lv-impersonate/.test(u) ? route.continue() : route.fulfill({ contentType: 'text/html', body: '<body>embedded' });
    if (!u.startsWith(WORKER)) return route.abort(); const p = u.slice(WORKER.length);
    if (p.startsWith('/fazil/') && p !== '/fazil/home') { const r = await S.api(p, { method: req.method(), headers: { 'content-type': req.headers()['content-type'] || '' }, ...(req.method() === 'POST' ? { body: req.postDataBuffer() } : {}) }); return route.fulfill({ status: r.status, headers: Object.fromEntries(r.headers), body: Buffer.from(await r.arrayBuffer()) }); }
    if (p === '/session/me') return route.fulfill({ json: { client_id: '9', client: CLIENT, email: ME } }); if (p === '/fazil/home') return route.fulfill({ json: { ok: true, to_confirm: {} } });
    if (p === '/quote/send') { S.st.sent++; return route.fulfill({ json: { ok: true } }); } if (p.includes('/meta/')) return route.fulfill({ json: { columns: [] } });
    return route.fulfill({ json: { list: p.includes('/tables/T/') ? [] : S.rows.L } });
  });
  await page.goto(file('fazil-desk.html') + hash); await expect(page.locator('#app')).toBeVisible(); return errors;
}
const row = (page, t) => page.locator('#page-fares .fare', { hasText: t }), FARE = { source: 'group', from: 'Dubai', to: 'Kochi', price: 650, currency: 'AED', total: 10, departure_date: day(20) };

test('quick publish: a dropped PDF, route, price, seats and end time; the bot record is right and Change shows it all again', async ({ page }) => {
  const S = await server(), errors = await boot(page, S); await expect(page.locator('#page-fares')).toContainText('No fares yet');
  const dt = await page.evaluateHandle(() => { const d = new DataTransfer(); d.items.add(new File(['%PDF-1.4 a'], 'Kochi.pdf', { type: 'application/pdf' })); return d; }); await page.dispatchEvent('#faDrop', 'drop', { dataTransfer: dt });
  const m = page.locator('.modal'); await expect(m).toContainText('Kochi.pdf'); await m.locator('[data-save]').click(); await expect(m.locator('[data-f=from] .er')).toContainText('From');
  await m.locator('#f_from').fill('Dubai'); await m.locator('#f_to').fill('Kochi <b>'); await m.locator('#f_price').fill('650.5'); await m.locator('#f_total').fill('40'); await m.locator('#f_expires_day').fill('2020-01-01'); await m.locator('[data-save]').click(); await expect(m.locator('[data-f=expires_day] .er')).toContainText('already passed');
  await m.locator('#f_expires_day').fill(day(5)); await m.locator('#f_expires_time').fill('17:30'); await m.locator('summary').click(); await m.locator('#f_airline').fill('IndiGo'); S.st.fail = 'fares/save'; await m.locator('[data-save]').click(); await expect(m.locator('[data-err]')).toContainText('busy'); S.st.fail = ''; await m.locator('[data-save]').click();
  await expect(row(page, 'Dubai to Kochi <b>')).toContainText('40 of 40 left'); await expect(row(page, 'Kochi')).toContainText('5:30 PM');
  expect(S.rows.G).toHaveLength(1); expect(S.rows.G[0]).toMatchObject({ client_id: '9', fare_price: 650.5, available_seats: 40, status: 'available', booking_deadline: day(5), airline: 'IndiGo' }); expect(S.rows.G[0].pdf_url).toMatch(/\/fazil\/share\/[0-9a-f]{32}\.pdf$/);
  expect(S.db.prepare('SELECT COUNT(*) n FROM fd_files').get().n).toBe(1);                       // the second try did not upload it twice
  await row(page, 'Kochi').getByRole('button', { name: 'Change' }).click(); await expect(m.locator('#f_expires_time')).toHaveValue('17:30'); await expect(m.locator('#f_airline')).toHaveValue('IndiGo'); await expect(m).toContainText('PDF version 1'); await m.locator('#f_total').fill('30');
  const [c] = await Promise.all([page.waitForEvent('filechooser'), m.locator('#fpPick').click()]); await c.setFiles(pdf('new')); const link = S.rows.G[0].pdf_url; await m.locator('[data-save]').click(); await expect(row(page, 'Kochi')).toContainText('30 of 30 left'); expect(S.rows.G[0].pdf_url).toBe(link); await expect.poll(() => S.db.prepare('SELECT MAX(version) v FROM fd_files').get().v).toBe(2); expect(errors).toEqual([]);
});

test('seats: book, hold, a teammate takes the last seat first, book the hold, release', async ({ page }) => {
  const S = await server(), { id } = await S.post('fares/save', { ...FARE, total: 3 }), errors = await boot(page, S);
  await row(page, 'Kochi').getByRole('button', { name: 'Seats' }).click(); const d = page.locator('.drawer'), m = page.locator('.modal'), book = async (who, n, how) => { await d.locator('[data-act=faBook]').click(); await m.locator('#f_name').fill(who); await m.locator('#f_seats').fill(String(n)); await m.locator('#f_how').selectOption(how); await m.locator('[data-save]').click(); };
  await book('Aisha <i>K</i> (+971500000001)', 1, 'book'); await expect(d.locator('.li', { hasText: 'Aisha' })).toContainText('Booked');
  await d.locator('[data-act=faBook]').click(); await m.locator('#f_name').fill('Rahul'); await m.locator('#f_seats').fill('2'); await S.post('fares/book', { source: 'group', id, name: 'Other', seats: 1, req: 'x' }); await m.locator('[data-save]').click(); await expect(m.locator('[data-f=seats] .er')).toContainText('Only 1 seat is left'); await m.locator('#f_seats').fill('1'); await m.locator('#f_how').selectOption('h2'); await m.locator('[data-save]').click();
  await expect(d.locator('.li', { hasText: 'Rahul' })).toContainText('On hold'); await expect(d).toContainText('All seats are taken'); await expect(d.locator('[data-act=faBook]')).toBeDisabled(); expect(S.rows.G[0]).toMatchObject({ available_seats: 0, status: 'closed' });
  await d.locator('.li', { hasText: 'Rahul' }).getByRole('button', { name: 'Book now' }).click(); await expect(d.locator('.li', { hasText: 'Rahul' })).toContainText('Booked');
  await d.locator('.li', { hasText: 'Other' }).getByRole('button', { name: 'Release' }).click(); await m.getByRole('button', { name: 'Release' }).click(); await expect(d.locator('.li', { hasText: 'Other' })).toHaveCount(0); await expect.poll(() => S.rows.G[0].available_seats).toBe(1); expect(S.rows.G[0].status).toBe('limited'); expect(errors).toEqual([]);
});

test('send, close, delete; an ended fare is not sent; home shows seats left', async ({ page }) => {
  const S = await server(), form = new FormData(); form.append('file', new Blob(['%PDF-1.4 a']), 'a.pdf'); form.append('kind', 'fare'); const f = (await (await S.api('/fazil/files', { method: 'POST', body: form })).json()).file; await S.post('fares/save', { ...FARE, doc_id: f.doc_id, expires_at: new Date(Date.now() + DAY).toISOString(), expires_day: day(1) });
  await boot(page, S, ''); await expect(page.locator('#page-dashboard')).toContainText('10 of 10 left'); await page.click('#sideNav [data-page=fares]');
  const send = async () => { await row(page, 'Kochi').getByRole('button', { name: 'Send' }).click(); await page.locator('.modal label', { hasText: 'Aisha' }).click(); await page.click('#sdS'); };
  await send(); await expect(page.locator('.toast', { hasText: 'was sent to' })).toBeVisible(); expect(S.st.sent).toBe(1);
  S.db.exec(`UPDATE fd_fares SET expires_at='2020-01-01T00:00:00.000Z'`); await send(); await expect(page.locator('#sdE')).toContainText('no longer on sale'); expect(S.st.sent).toBe(1); await page.keyboard.press('Escape'); await expect(row(page, 'Kochi')).toHaveCount(0);
  await page.selectOption('#faS', 'all'); await expect(row(page, 'Kochi')).toContainText('Expired'); const more = async a => { await row(page, 'Kochi').getByRole('button', { name: 'More' }).click(); await page.locator(`.modal [data-act=${a}]`).click(); };
  await more('faClose'); await expect(row(page, 'Kochi')).toContainText('Closed'); await more('faDel'); await page.locator('.modal [data-yes]').click(); await expect(row(page, 'Kochi')).toHaveCount(0); expect(S.rows.G).toHaveLength(0);
});

test('an older fare works as it is; phone width; an unfinished new fare is kept', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 }); const S = await server(); S.rows.S.push({ Id: 70, client_id: '9', sector: 'DXB - CCJ', fare_price: 500, currency: 'AED', available_seats: 6, status: 'available' }); const errors = await boot(page, S);
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.querySelector('#content').scrollWidth <= innerWidth); await expect(row(page, 'DXB to CCJ')).toContainText('6 of 6 left'); expect(await fits()).toBe(true);
  if (process.env.SHOT) { await page.screenshot({ path: process.env.SHOT + 'fa-m.png' }); await row(page, 'DXB').getByRole('button', { name: 'Seats' }).click(); await page.waitForTimeout(300); await page.screenshot({ path: process.env.SHOT + 'fa-m2.png' }); await page.keyboard.press('Escape'); }
  await page.locator('.phead [data-act=faNew]').click(); await page.fill('#f_from', 'Sharjah'); await page.locator('.modal .modal-f [data-close]').click(); await page.locator('.phead [data-act=faNew]').click(); await expect(page.locator('#f_from')).toHaveValue('Sharjah'); await page.click('[data-fresh]'); await expect(page.locator('#f_from')).toHaveValue('');
  const [c] = await Promise.all([page.waitForEvent('filechooser'), page.click('#fpPick')]); await c.setFiles(pdf('z')); await expect(page.locator('#fpName')).toHaveText('z.pdf'); expect(errors).toEqual([]);
});
