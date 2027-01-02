// KMC on a phone: an itinerary's PDF opens inside the app (never a new window or the print screen, which
// closed the Android app) and goes to the customer from one screen.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
test.use({ serviceWorkers: 'block' });
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ITIN = { Id: 7, title: 'A Tulip Season Escape to Paradise By Train', client_name: 'Sarath Kumar', destination: 'Srinagar', nights: 10, currency: 'INR', adult_price: 27000, adults: 2, created_at: '2026-12-25',
  days: [{ day_no: 1, title: 'KERALA TO DELHI', items: [] }, { day_no: 2, title: 'TRAIN JOURNEY', items: [{ type: 'activity', description: 'On the train' }] }, { day_no: 3, title: 'DELHI', items: [] }] };
const LEADS = [{ Id: 11, Name: 'Sarath Kumar', Phone: '919847000011' }, { Id: 12, Name: 'Sarath Menon', Phone: '919847000012' }];
async function open(page, { width = 390, kmc = true, answers = [] } = {}) {
  await page.setViewportSize({ width, height: 844 });
  const sends = [], errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => { window.__out = []; const o = window.open; window.open = (...a) => { window.__out.push('open'); return o.apply(window, a); }; window.print = () => window.__out.push('print'); });
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.host === 'app.test') return route.fulfill({ path: path.join(ROOT, url.pathname) }).catch(() => route.abort());
    if (url.pathname === '/kmc/traveller') return route.fulfill({ json: { traveller_no: 'KMC-T-00001' } });
    if (url.pathname === '/kmc/settings') return route.fulfill({ json: { settings: { terms: '', cancellation_policy: '' } } });
    if (url.pathname === '/kmc/itinerary/send') { sends.push(route.request().postDataJSON()); const a = answers.shift(); return route.fulfill(a || { json: { ok: true, via: 'chat' } }); }
    if (url.pathname.includes('/api/v2/')) return route.fulfill({ json: route.request().method() === 'PATCH' ? {} : { Id: 7, itin_number_seq: 5, list: [] } });
    return route.abort();
  });
  await page.goto('https://app.test/travel-agency.html?client=7&token=t');
  await page.waitForFunction(() => typeof renderItinList === 'function' && window.KmcDocs);
  await page.evaluate(({ it, leads, kmc }) => {
    clientRecord = { client_name: 'Kerala Mountaineering Club', itin_number_seq: 4, wa_phone_id: '1', ...(kmc ? { custom_dashboard: 'kmc' } : {}) };
    _taTravelSettings = { itin_share_pdf: false, itin_auto_images: false }; allLeads = leads; _taItineraries = [it];
    document.body.innerHTML = '<div id="t" style="padding:16px">' + renderItinList() + '</div>';
  }, { it: ITIN, leads: LEADS, kmc });
  return { sends, errors, out: () => page.evaluate(() => window.__out) };
}
test('PDF opens in the app, then Send: customer already found, one tap', async ({ page }) => {
  const { sends, errors, out } = await open(page);
  await page.getByRole('button', { name: 'PDF' }).click();
  const view = page.locator('.kd-pv'); await expect(view.locator('canvas').first()).toBeVisible();
  await expect(view.getByRole('button', { name: 'Share / save' })).toBeVisible();
  await view.getByRole('button', { name: 'Send on WhatsApp' }).click();
  const s = page.locator('.kd'); await expect(s.locator('[data-itin-to] .on')).toContainText('919847000011');
  expect(await s.locator('.kd-b').evaluate(e => e.scrollWidth <= e.clientWidth)).toBe(true); await expect(s.getByRole('button', { name: 'View PDF' })).toBeInViewport({ ratio: 1 });
  await expect(s.locator('[data-kd-msg]')).toHaveValue(/^Hi Sarath, here is your itinerary for A Tulip Season/);
  await s.getByRole('button', { name: 'Send message + PDF' }).click(); await expect(s).toHaveCount(0);
  expect(sends.length).toBe(1); expect(sends[0]).toMatchObject({ lead_id: 11, itin_id: 7, title: ITIN.title }); expect(sends[0].pdf).toMatch(/^data:application\/pdf.*base64,JVBERi/);
  expect(await out()).toEqual([]); expect(errors).toEqual([]);
});
test('another customer by name, a typed number, a wrong number, and asked before a repeat', async ({ page }) => {
  const { sends } = await open(page, { answers: [{ status: 409, json: { code: 'already_sent', last: { attempt: 1, at: '2026-12-25T10:00:00Z', title: 'Itinerary', status: 'sent' } } }] });
  const asked = []; page.on('dialog', d => { asked.push(d.message()); d.accept(); });
  const go = page.locator('.itin-send'), s = page.locator('.kd'), q = s.locator('[data-itin-q]'), send = s.getByRole('button', { name: 'Send message + PDF' });
  await go.click(); await q.fill('menon'); await s.locator('[data-itin-to] button', { hasText: 'Sarath Menon' }).click();
  await send.click(); await expect(s).toHaveCount(0);
  expect(sends.map(x => [x.lead_id, x.resend])).toEqual([[12, undefined], [12, 1]]); expect(asked[0]).toContain('already sent');
  await go.click(); await q.fill('98470'); await expect(s.locator('[data-itin-to] button')).toHaveCount(2); await send.click();
  await expect(s.locator('.kd-e')).toContainText('full WhatsApp number'); expect(sends.length).toBe(2);
  await q.fill('+91 98479 99999'); await send.click(); await expect(s).toHaveCount(0);
  expect(sends[2]).toMatchObject({ lead_id: 0, phone: '+91 98479 99999' });
});
test('phone card: the title has the full width, Send is the main button, nothing runs off', async ({ page }) => {
  await open(page);
  const m = await page.evaluate(() => { const c = document.querySelector('.itin-card'), w = e => e.getBoundingClientRect().width; return { title: w(c.querySelector('.itin-hd>div')) / w(c), send: w(c.querySelector('.itin-send')) / w(c), over: document.documentElement.scrollWidth > innerWidth, low: [...c.querySelectorAll('.itin-act button')].some(b => b.getBoundingClientRect().height < 44) }; });
  expect(m.title).toBeGreaterThan(.85); expect(m.send).toBeGreaterThan(.85); expect(m.over).toBe(false); expect(m.low).toBe(false);
});
test('other accounts: a phone gets the same viewer without the KMC send; a PC keeps its print window', async ({ page }) => {
  const a = await open(page, { kmc: false });
  await page.getByRole('button', { name: 'PDF' }).click(); await expect(page.locator('.kd-pv canvas').first()).toBeVisible();
  await expect(page.locator('.kd-pv [data-v="act"]')).toHaveCount(0); expect(await a.out()).toEqual([]);
  await page.locator('.kd-pv [data-v="x"]').click(); await page.setViewportSize({ width: 1280, height: 800 });
  const [pop] = await Promise.all([page.waitForEvent('popup'), page.getByRole('button', { name: 'PDF' }).click()]); await expect(pop.locator('h1')).toContainText('Tulip');
});
