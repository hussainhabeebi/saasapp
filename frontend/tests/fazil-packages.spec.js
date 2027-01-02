// Fazil Desk phase 2: packages, documents, policies and the customer PDF. Every request is mocked; the
// server's own rules are tested in cloudflare-worker/fazil-library.test.js.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const file = f => 'file://' + path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../' + f);
const WORKER = 'https://leadvyne-api-proxy.leadvyne.workers.dev', ME = 'fazil@fazil.example';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const CLIENT = { Id: 9, client_name: 'fazil.ai', industry: 'travel', authentik_email: ME, custom_dashboard: 'fazil-desk', deal_currency: 'AED', ta_table_ids: '{"bookings":"ftrips","packages":"fpkg"}', support_phone: '+971 50 000 0000' };
const PKG = () => ({ Id: 5, name: 'Kerala Family Tour', type: 'tour', destination: 'Kochi, Munnar', nights: 2, currency: 'AED', base_price: 1800, sell_price: 0, inclusions: '["Breakfast"]', exclusions: '["Flights"]', notes: 'SECRET NOTE', pdf_url: 'https://drive.google.com/file/d/old/view', pax_max: 40 });
const DAY = (title, photos, price) => ({ title, text: 'Text of ' + title, stay: 'Hotel A', meals: ['breakfast'], photos, price });

async function boot(page, { hash = '#packages', pkgs = [PKG()], plans = {}, chat = '77' } = {}) {
  const S = { pkgs, plans, files: [], policies: [], calls: [], bodies: {}, errors: [], conflict: false, saveFails: false, n: 100 };
  page.on('pageerror', e => S.errors.push(e.message));
  await page.addInitScript(me => { localStorage.setItem('lv_session', 't'); localStorage.setItem('lv_me_email', me); }, ME);
  await page.route('**/*', async route => {
    const req = route.request(), u = req.url(), m = req.method();
    if (u.startsWith('file://')) return /fazil-\w+\.(html|js)|vendor\/jspdf|twa\.js|lv-impersonate/.test(u) ? route.continue() : route.fulfill({ contentType: 'text/html', body: '<body>embedded' });
    if (!u.startsWith(WORKER)) return route.abort();
    const p = decodeURIComponent(u.slice(WORKER.length)), ct = req.headers()['content-type'] || '', body = ct.includes('json') ? req.postDataJSON() : null; S.calls.push({ m, p, body });
    const J = (json, status = 200) => route.fulfill({ json, status }), cur = d => S.files.filter(f => f.doc_id === d).at(-1), pdf = id => S.files.filter(f => f.owner_id === id).at(-1) || null;
    if (p === '/session/me') return J({ client_id: '9', client: CLIENT, email: ME });
    if (p === '/fazil/session') return J({ ok: true, role: 'manager' }); if (p === '/fazil/home') return J({ ok: true, to_confirm: {} });
    if (p === '/fazil/files' && m === 'POST') {
      const raw = req.postDataBuffer(), t = raw.toString('latin1'), f = k => t.match(new RegExp(`name="${k}"\r\n\r\n([^\r]*)`))?.[1] || '', at = t.indexOf('\r\n\r\n', t.indexOf('filename=')) + 4, old = cur(f('doc_id')), id = ++S.n;
      S.bodies[id] = raw.subarray(at, t.indexOf('\r\n------', at)); const x = { id, doc_id: old?.doc_id || 'd' + id, kind: old?.kind || f('kind'), name: f('name') || old?.name || 'x', size: 10, version: (old?.version || 0) + 1, made: f('made') || 'upload', owner_id: old?.owner_id || Number(f('owner_id')) || 0, by: ME, at: new Date().toISOString() };
      x.link = x.kind === 'other' || x.kind === 'photo' ? '' : `${WORKER}/fazil/share/${x.doc_id}.pdf`; S.files.push(x); return J({ file: x });
    }
    if (p === '/fazil/files') return J({ list: [...new Set(S.files.filter(f => !['photo', 'cover'].includes(f.kind)).map(f => f.doc_id))].map(d => ({ ...cur(d), versions: cur(d).version })) });
    if (p.startsWith('/fazil/files/versions')) return J({ list: S.files.filter(f => p.endsWith('=' + f.doc_id)).reverse().map((f, i) => ({ ...f, current: !i })) });
    if (p.startsWith('/fazil/files/get')) { const id = p.split('=')[1]; return route.fulfill({ body: S.bodies[id] || PNG, contentType: S.bodies[id]?.toString('latin1', 0, 4) === '%PDF' ? 'application/pdf' : 'image/png' }); }
    if (p === '/fazil/files/remove') { S.files = S.files.filter(f => f.doc_id !== body.doc_id); return J({ ok: true }); }
    if (p.startsWith('/fazil/share/')) return route.fulfill({ body: PNG, contentType: 'image/png' });
    if (p === '/fazil/policies') { if (m === 'POST') { S.policies.push({ ...body, id: ++S.n }); return J({ ok: true }); } return J({ list: S.policies }); }
    if (p === '/fazil/packages') return J({ by: Object.fromEntries(S.pkgs.map(k => [k.Id, { days: S.plans[k.Id]?.data.days.length || 0, pdf: pdf(k.Id) }])) });
    if (p.startsWith('/fazil/packages/one')) { const id = Number(p.split('=')[1]); return J({ ...(S.plans[id] || { version: 0, data: { days: [], policies: [], show_day_price: false } }), pdf: pdf(id) }); }
    if (p === '/fazil/packages/save') { if (S.conflict) return J({ error: 'x', code: 'changed', by: 'riya@fazil.example' }, 409); S.plans[body.id] = { version: body.version + 1, data: { ...body.data, days: body.data.days.map(d => ({ ...d, price: d.price === '' ? null : Number(d.price) })) } }; return J({ version: body.version + 1 }); }
    if (p === '/fazil/packages/arrange') return J({ days: [[body.places[1]], [body.places[0]]] });
    if (p === '/fazil/packages/remove') return J({ ok: true });
    if (p === '/quote/send') return J({ ok: true });
    if (p.includes('/meta/')) return J({ columns: ['Id', 'Name', 'Phone', 'TravelStatus', 'QualAnswers', 'name', 'type', 'region', 'destination', 'currency', 'keywords', 'notes', 'booking_url', 'nights', 'sell_price', 'child_price', 'child_nobed_price', 'infant_price', 'image_url', 'image_url_2', 'image_url_3', 'inclusions', 'exclusions', 'pdf_url'].map(title => ({ title })) });
    if (p.includes('/tables/fpkg/')) {
      if (S.saveFails && m !== 'GET') return J({ error: 'the database is busy' }, 503);
      if (m === 'PATCH') { Object.assign(S.pkgs.find(k => k.Id === body.Id), body); return J({}); } if (m === 'POST') { S.pkgs.push({ ...body, Id: ++S.n }); return J({ Id: S.n }); }
      if (m === 'DELETE') { S.pkgs = S.pkgs.filter(k => k.Id !== body.Id); return J({}); } return J({ list: S.pkgs });
    }
    if (p.includes('/tables/ftrips/')) return J({ list: [] });
    return J({ list: [{ Id: 41, Name: 'Aisha', Phone: '971500000001', ConversationID: chat }] });
  });
  await page.goto(file('fazil-desk.html') + hash); await expect(page.locator('#app')).toBeVisible(); return S;
}
// What is printed, in order: the texts and [photo] marks of all pages.
function printed(buf) {
  const s = buf.toString('latin1'); let out = '';
  for (const m of s.matchAll(/stream\r?\n/g)) { const at = m.index + m[0].length, end = s.indexOf('endstream', at); let t; try { t = zlib.inflateSync(buf.subarray(at, end)).toString('latin1'); } catch { continue; } if (!/\bBT\b/.test(t)) continue; for (const x of t.matchAll(/\(((?:\\.|[^\\)])*)\)\s*Tj|\/I\d+ Do/g)) out += x[1] !== undefined ? x[1].replace(/\\([()\\])/g, '$1') + '\n' : '[photo]\n'; }
  return out;
}
const open = async (page, name = 'Kerala Family Tour') => { await page.locator('#page-packages .t', { hasText: name }).click(); await expect(page.locator('#pkState')).toBeVisible(); };
const save = async page => { await page.click('#pkSave'); await expect(page.locator('#pkState')).toHaveText('Saved'); };
const photo = (n = 'a.png') => ({ name: n, mimeType: 'image/png', buffer: PNG });
async function choose(page, click, files) { const [c] = await Promise.all([page.waitForEvent('filechooser'), click()]); await c.setFiles(files); }

test('a package keeps every detail: days, photos, prices, policies; the old link stays until a PDF is made', async ({ page }) => {
  const S = await boot(page); S.policies.push({ id: 1, type: 'refund', title: 'Refund', text: 'Within 7 days' });
  await open(page); await expect(page.locator('#pk_sell_price')).toHaveValue('1800');             // an older package had only the base price
  await page.click('[data-act=pkDayAdd] >> nth=0'); await page.keyboard.type('Arrival in Kochi'); await page.locator('.pkday').getByLabel('What happens').fill('Fort Kochi walk'); await page.locator('.pkday').getByLabel('Lunch').check(); await page.locator('.pkday').getByLabel('Stay').fill('Houseboat'); await page.locator('.pkday').getByLabel('Price for this day').fill('350');
  await choose(page, () => page.locator('.addph').first().click(), [photo(), photo('b.png')]); await expect(page.locator('.pkday .ph')).toHaveCount(2);
  await page.click('[data-act=pkPol]'); await page.locator('.modal button', { hasText: 'Refund' }).click(); await page.locator('.pkpol textarea').fill('Within 3 days');
  await expect(page.locator('#pkState')).toHaveText('Not saved yet'); await save(page);
  expect(S.pkgs[0]).toMatchObject({ sell_price: 1800, pdf_url: 'https://drive.google.com/file/d/old/view', pax_max: 40, base_price: 1800 }); expect(S.policies[0].text).toBe('Within 7 days');
  await page.locator('.pkbar [data-page=packages]').click(); await open(page);
  const d = page.locator('.pkday'); await expect(d.locator('[data-p$=title]')).toHaveValue('Arrival in Kochi'); await expect(d.getByLabel('What happens')).toHaveValue('Fort Kochi walk'); await expect(d.getByLabel('Lunch')).toBeChecked(); await expect(d.getByLabel('Breakfast')).not.toBeChecked(); await expect(d.getByLabel('Stay')).toHaveValue('Houseboat'); await expect(d.getByLabel('Price for this day')).toHaveValue('350'); await expect(d.locator('.ph')).toHaveCount(2); await expect(page.locator('.pkpol textarea')).toHaveValue('Within 3 days');
  expect(S.errors).toEqual([]);
});

test('PDF: photos under their own day, a hidden day price and team notes are never printed', async ({ page }) => {
  const S = await boot(page, { plans: { 5: { version: 1, data: { days: [DAY('First', [11], 777), DAY('Second', [], null), DAY('Third \u0D15\u0D4A\u0D1A\u0D4D\u0D1A\u0D3F', [12, 13], 0)], policies: [{ type: 'terms', title: 'Our terms', text: 'Pay early' }], show_day_price: false } } } });
  await open(page); await page.click('[data-act=pkPublish]'); await page.getByRole('button', { name: 'Use this PDF' }).click(); await expect(page.locator('.toast')).toContainText('The customer PDF is ready');
  const x = S.files.at(-1), t = printed(S.bodies[x.id]); expect(S.pkgs[0].pdf_url).toBe(x.link); if (process.env.SHOT) (await import('node:fs')).writeFileSync(process.env.SHOT + 'pkg.pdf', S.bodies[x.id]);
  const part = (a, b) => t.slice(t.indexOf(a), b ? t.indexOf(b) : undefined), n = s => (s.match(/\[photo\]/g) || []).length;
  expect(n(part('Day 1', 'Day 2'))).toBe(1); expect(n(part('Day 2', 'Day 3'))).toBe(0); expect(n(part('Day 3', 'Included'))).toBe(4);      // two photos, and the Malayalam title in two places, drawn as a picture
  for (const s of ['First', 'Text of Second', 'Breakfast', 'Flights', 'Our terms', 'Pay early', 'AED 1,800']) expect(t).toContain(s); for (const s of ['777', 'SECRET', 'Total of']) expect(t).not.toContain(s);
  // Shown when the switch is on. The PDF is made again by saving, as a new version of the same document.
  await page.check('#pkShow'); await save(page); const y = S.files.at(-1); expect([y.doc_id, y.version]).toEqual([x.doc_id, 2]); expect(printed(S.bodies[y.id])).toContain('AED 777'); expect(S.errors).toEqual([]);
});

test('days and photos: drag, buttons and keyboard do the same; Undo brings back', async ({ page }) => {
  await page.setViewportSize({ width: 1300, height: 1500 });
  const S = await boot(page, { plans: { 5: { version: 1, data: { days: [DAY('One', [11], null), DAY('Two', [], null), DAY('Three', [], null)], policies: [], show_day_price: false } } } }); await open(page);
  const days = () => page.locator('.pkday [data-p$=title]').evaluateAll(a => a.map(x => x.value)), mid = async l => { const b = await l.boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
  const drag = async (a, z) => { const [x, y] = await mid(a), [i, j] = await mid(z); await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + 12, y + 12); await page.mouse.move(i, j, { steps: 6 }); await expect(page.locator('.pkday.drop')).toHaveCount(1); await page.mouse.up(); };
  await page.locator('#pkDays').scrollIntoViewIfNeeded(); await page.locator('#content').evaluate(c => { c.scrollTop = document.querySelector('#pkDays').offsetTop - 150; });
  await drag(page.locator('.pkday .ph img'), page.locator('.pkday').nth(1).locator('textarea')); await expect(page.locator('.pkday').nth(1).locator('.ph')).toHaveCount(1); await expect(page.locator('.pkday').nth(0).locator('.ph')).toHaveCount(0);
  await drag(page.locator('.pkday').nth(1).locator('.grip'), page.locator('.pkday').nth(0).locator('textarea')); expect(await days()).toEqual(['Two', 'One', 'Three']); await page.waitForTimeout(120);
  await page.locator('.pkday').nth(0).locator('[data-act=pkDown]').focus(); await page.keyboard.press('Enter'); expect(await days()).toEqual(['One', 'Two', 'Three']); await page.keyboard.press('Enter'); expect(await days()).toEqual(['One', 'Three', 'Two']);
  await page.locator('[data-act=pkPhMove]').click(); await page.locator('.modal button', { hasText: 'Day 1' }).click(); await expect(page.locator('.pkday').nth(0).locator('.ph')).toHaveCount(1);
  await page.locator('.pkday').nth(1).locator('[data-act=pkDayDel]').click(); expect(await days()).toEqual(['One', 'Two']); await page.getByRole('button', { name: 'Undo' }).click(); expect(await days()).toEqual(['One', 'Three', 'Two']);
  await save(page); expect(S.plans[5].data.days.map(d => [d.title, d.photos.length])).toEqual([['One', 1], ['Three', 0], ['Two', 0]]);
});

test('unsaved work: warned on leaving, kept as a draft, never lost by a failed or refused save', async ({ page }) => {
  const S = await boot(page); await open(page); await page.fill('#pk_destination', 'Wayanad');
  page.once('dialog', d => d.dismiss()); await page.click('#sideNav [data-page=dashboard]'); await expect(page.locator('#pk_destination')).toHaveValue('Wayanad');
  S.saveFails = true; await page.click('#pkSave'); await expect(page.locator('.toast.err')).toContainText('the database is busy'); await expect(page.locator('#pkState')).toHaveText('Not saved yet');
  S.saveFails = false; S.conflict = true; await page.click('#pkSave'); await expect(page.locator('.modal')).toContainText('Someone else saved'); expect(S.pkgs[0].destination).toBe('Kochi, Munnar'); await page.getByRole('button', { name: 'Stay here' }).click();
  page.once('dialog', d => d.accept()); await page.click('#sideNav [data-page=dashboard]'); await page.click('#sideNav [data-page=packages]'); await open(page); await expect(page.locator('#pk_destination')).toHaveValue('Kochi, Munnar');
  await page.click('[data-act=pkOld]'); await expect(page.locator('#pk_destination')).toHaveValue('Wayanad'); S.conflict = false; await save(page); expect(S.pkgs[0].destination).toBe('Wayanad');
});

test('new package: name needed, places arranged, a second try never makes a second package', async ({ page }) => {
  const S = await boot(page); await page.click('#btnNew'); await page.locator('#newMenu button', { hasText: 'Package' }).first().click(); await expect(page.locator('#pkState')).toHaveText('New');
  await page.click('#pkSave'); await expect(page.locator('[data-f=name] .er')).toContainText('package name'); await page.fill('#pk_name', 'Wayanad Tour');
  await page.click('[data-act=pkArrange]'); await page.locator('.modal textarea').fill('Edakkal Caves\nBanasura Dam'); await page.locator('.modal input').fill('2'); await page.getByRole('button', { name: 'Arrange', exact: true }).click(); await expect(page.locator('.pkday [data-p$=title]').first()).toHaveValue('Banasura Dam');
  S.conflict = true; await page.click('#pkSave'); await page.getByRole('button', { name: 'Stay here' }).click(); S.conflict = false; await save(page);
  expect(S.pkgs.filter(p => p.name === 'Wayanad Tour')).toHaveLength(1); expect(S.plans[S.pkgs[1].Id].data.days).toHaveLength(2); expect(S.pkgs[1]).toMatchObject({ client_id: '9', pax_max: 99 });
});

test('documents: add, replace as a new version, send only after a choice, remove a package PDF safely', async ({ page }) => {
  const S = await boot(page, { hash: '#documents' }), pdf = n => ({ name: n + '.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 ' + n) });
  await choose(page, () => page.locator('.phead [data-act=docAdd]').click(), [pdf('Brochure <b>x</b>')]); await page.locator('.modal [data-save]').click(); await expect(page.locator('#page-documents .li')).toContainText('Brochure <b>x</b>');
  await page.locator('[data-act=docMore]').click(); await choose(page, () => page.locator('[data-act=docReplace]').click(), [pdf('new')]); await page.getByRole('button', { name: 'Replace', exact: true }).click(); await expect(page.locator('#page-documents .li')).toContainText('version 2');
  await page.locator('[data-act=docSend]').click(); await expect(page.locator('#sdS')).toBeDisabled(); await page.locator('.modal label', { hasText: 'Aisha' }).click(); expect(S.calls.some(c => c.p === '/quote/send')).toBe(false); await page.click('#sdS'); await expect(page.locator('.toast', { hasText: 'was sent to Aisha' })).toBeVisible(); expect(S.calls.filter(c => c.p === '/quote/send')).toHaveLength(1);
  S.files.push({ id: 900, doc_id: 'pk', kind: 'package', owner_id: 5, name: 'Kerala PDF', version: 1, size: 5, by: ME, at: new Date().toISOString(), link: 'https://x/pk.pdf' }); S.pkgs[0].pdf_url = 'https://x/pk.pdf'; await page.click('#btnRefresh');
  await page.locator('.li', { hasText: 'Kerala PDF' }).locator('[data-act=docMore]').click(); await page.locator('[data-act=docRemove]').click(); await page.locator('.modal [data-yes]').click(); await expect(page.locator('.li', { hasText: 'Kerala PDF' })).toHaveCount(0); expect(S.pkgs[0].pdf_url).toBe('');   // the bot keeps no dead link
  expect(S.errors).toEqual([]);
});

test('policies page, and the phone layout without sideways scrolling', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 }); const S = await boot(page, { hash: '#policies', plans: { 5: { version: 1, data: { days: [DAY('One', [11, 12], 300), DAY('Two', [], null)], policies: [{ type: 'terms', title: 'T', text: 'x' }], show_day_price: false } } } }), fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.querySelector('#content').scrollWidth <= innerWidth);
  await page.locator('.phead [data-act=polEdit]').click(); await page.locator('.modal [data-save]').click(); await expect(page.locator('[data-f=title] .er')).not.toBeEmpty(); await page.locator('#f_title').fill('Standard'); await page.locator('#f_text').fill('48 hours before'); await page.locator('.modal [data-save]').click();
  await expect(page.locator('#page-policies .li')).toContainText('48 hours before'); expect(await fits()).toBe(true);
  await page.locator('#bottomNav [data-act=more]').click(); await page.locator('#moreSheet [data-page=packages]').click(); expect(await fits()).toBe(true); await open(page); expect(await fits()).toBe(true); if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT + 'pk-m.png', fullPage: false }); expect(S.errors).toEqual([]);
});
