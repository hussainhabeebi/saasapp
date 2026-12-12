// Campaigns → 🗓️ Template Gallery: the occasions calendar (template-gallery.js) and the gallery
// view in broadcast.html. Hermetic: file://, every Worker request answered by the stub below.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pageUrl = 'file://' + path.resolve(__dirname, '../broadcast.html');
const ctx = {};
vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../template-gallery.js'), 'utf8'), { globalThis: ctx });
const TG = ctx.TemplateGallery;

test.describe('calendar', () => {
  test('rule-based dates', () => {
    expect(TG.easter(2026)).toBe('2026-04-05');
    expect(TG.easter(2027)).toBe('2027-03-28');
    expect(TG.nthWeekday(2027, 5, 0, 2)).toBe('2027-05-09'); // Mother's Day
    expect(TG.nthWeekday(2027, 6, 0, 3)).toBe('2027-06-20'); // Father's Day
    const bf = TG.OCCASIONS.find((o) => o.id === 'black_friday');
    expect(TG.dateFor(bf, 2026)).toBe('2026-11-27');
    expect(TG.dateFor(bf, 2027)).toBe('2027-11-26');
    expect(TG.dateFor(TG.OCCASIONS.find((o) => o.id === 'cyber_monday'), 2026)).toBe('2026-11-30');
    expect(TG.dateFor(TG.OCCASIONS.find((o) => o.id === 'dhanteras'), 2027)).toBe('2027-10-27');
  });

  test('upcoming: sorted, region-filtered, crosses the new year, flags late submissions', () => {
    const india = TG.upcoming('2026-11-25', 120, 'india').map((x) => x.id);
    expect(india.slice(0, 4)).toEqual(['black_friday', 'cyber_monday', 'christmas', 'year_end']);
    expect(india).toContain('republic_day');
    expect(india).toContain('ramadan');
    expect(india).not.toContain('uae_national_day');
    const gulf = TG.upcoming('2026-11-25', 120, 'gulf').map((x) => x.id);
    expect(gulf).toContain('uae_national_day');
    expect(gulf).not.toContain('republic_day');
    const xmas = TG.upcoming('2026-11-25', 120, 'all').find((x) => x.id === 'christmas');
    expect(xmas).toMatchObject({ date: '2026-12-25', daysAway: 30, campaignStart: '2026-12-15', submitBy: '2026-12-13', late: false });
    expect(TG.upcoming('2026-11-25', 120, 'all').find((x) => x.id === 'black_friday').late).toBe(true);
  });

  test('a lunar festival with no date row for a year is left out, not guessed', () => {
    expect(TG.dateFor(TG.OCCASIONS.find((o) => o.id === 'onam'), 2030)).toBe(null);
    const years = TG.upcoming('2029-06-01', 300, 'all').map((x) => x.id);
    expect(years).not.toContain('diwali');
    expect(years).toContain('christmas');
  });

  test('every occasion has a date some time in 2027 and two drafts within Meta limits', () => {
    for (const o of TG.OCCASIONS) {
      expect(TG.dateFor(o, 2027), o.id).toMatch(/^2027-/);
      const it = TG.upcoming('2027-01-01', 365, 'all').find((x) => x.id === o.id);
      for (const d of TG.drafts(it)) {
        expect(d.name).toMatch(/^[a-z0-9_]+$/);
        expect(d.body.length).toBeLessThan(1024);
        expect(d.examples.length).toBe(Math.max(...(d.body.match(/\{\{(\d)\}\}/g) || []).map((m) => Number(m[2]))));
        d.buttons.forEach((b) => expect(b.text.length).toBeLessThanOrEqual(25));
      }
    }
  });

  test('region from timezone', () => {
    expect(TG.regionFromTimezone('Asia/Kolkata')).toBe('india');
    expect(TG.regionFromTimezone('Asia/Dubai')).toBe('gulf');
    expect(TG.regionFromTimezone('Europe/London')).toBe('all');
  });
});

async function open(page, calls) {
  await page.clock.setFixedTime(new Date('2026-11-25T09:00:00'));
  await page.addInitScript(() => { localStorage.setItem('lv_cid', '42'); localStorage.setItem('lv_session', 'tok'); localStorage.setItem('lv_tg_region', 'india'); });
  await page.route('**/*', async (route) => {
    const req = route.request(), url = req.url();
    if (url.startsWith('file://')) return route.continue();
    const json = (body) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (url.includes('/records/42')) return json({ Id: 42, client_name: 'Acme Travel', industry: 'travel', chatwoot_inbox_id: 5 });
    if (url.includes('/records?where=(ClientId')) return json({ list: [], pageInfo: { isLastPage: true } });
    if (url.endsWith('/broadcast/media') && req.method() === 'POST') { calls.push({ url, size: req.postDataBuffer()?.length || 0 }); return json({ ok: true, key: 'bcmedia/42/posteraaaaaaaaaaaaaaaa.jpg', format: 'IMAGE', url: 'https://w.test/broadcast/media/bcmedia/42/posteraaaaaaaaaaaaaaaa.jpg' }); }
    if (url.includes('/broadcast/media/')) return route.fulfill({ status: 200, contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64') });
    if (url.includes('/broadcast/templates') && req.method() === 'GET') return json({ ok: true, templates: [
      { name: 'christmas_2026_offer', status: 'APPROVED', language: 'en', components: [{ type: 'HEADER', format: 'IMAGE' }, { type: 'BODY', text: 'Merry Christmas, {{1}}!' }] },
      { name: 'christmas_2026_wishes', status: 'PENDING', language: 'en', components: [{ type: 'BODY', text: 'x' }] },
    ] });
    if (url.endsWith('/broadcast/templates') && req.method() === 'POST') { calls.push({ url, body: req.postDataJSON() }); return json({ ok: true }); }
    return json({});
  });
  await page.goto(pageUrl);
  await expect(page.locator('#main')).toBeVisible();
}

test('home shows the next occasion; the gallery lists the calendar with poster and status', async ({ page }) => {
  const calls = [];
  await open(page, calls);
  await page.evaluate(() => showTab('home'));
  await expect(page.locator('#cpNextOccasion')).toContainText('Black Friday is in 2 days');
  await page.locator('#cpNextOccasion').getByRole('button', { name: 'Open gallery' }).click();
  await expect(page.locator('#view-gallery')).toBeVisible();
  const cards = page.locator('#tgUpcoming .tg-card');
  await expect(cards.first()).toContainText('Black Friday');
  await expect(cards.first()).toContainText('Submit today');
  await expect(page.locator('#tgUpcoming [data-occasion=uae_national_day]')).toHaveCount(0);
  const xmas = page.locator('#tgUpcoming [data-occasion=christmas]');
  await expect(xmas).toContainText('submit by');
  await expect(xmas.getByRole('button', { name: 'Broadcast' })).toBeVisible();
  await expect(xmas.locator('.badge')).toHaveText('PENDING');
  expect(await xmas.locator('img').evaluate((i) => i.naturalWidth)).toBe(1080);
  await page.getByRole('button', { name: '🇦🇪 Gulf' }).click();
  await expect(page.locator('#tgUpcoming [data-occasion=uae_national_day]')).toHaveCount(1);
  await expect(page.locator('#tgUpcoming [data-occasion=republic_day]')).toHaveCount(0);
  await expect(page.locator('#tgEvergreen .tg-card')).toHaveCount(5);
  expect(await page.locator('#tgEvergreen img').last().evaluate((i) => i.complete && i.naturalWidth)).toBe(1080);
});

test('Use this fills the form with the draft and uploads the poster as the header image', async ({ page }) => {
  const calls = [];
  await open(page, calls);
  await page.evaluate(() => showTab('gallery'));
  await page.locator('#tgUpcoming [data-occasion=republic_day]').getByRole('button', { name: '🎁 Offer' }).click();
  await expect(page.locator('#view-templates')).toBeVisible();
  await expect(page.locator('#newTplName')).toHaveValue('republic_day_2027_offer');
  await expect(page.locator('#newTplHeaderType')).toHaveValue('IMAGE');
  await expect(page.locator('#tplHeaderMediaHint')).toContainText('Poster made for you');
  await expect(page.locator('#createPreview img')).toBeVisible();
  await expect(page.locator('#tplBtn0')).toHaveValue('Show me offers');
  await page.getByRole('button', { name: 'Submit to Meta' }).click();
  await expect(page.locator('#createMsg')).toContainText('Submitted');
  expect(calls[0].size).toBeGreaterThan(10000);
  const body = calls.find((c) => c.body).body;
  expect(body).toMatchObject({ name: 'republic_day_2027_offer', category: 'MARKETING', header_format: 'IMAGE', header_media_key: 'bcmedia/42/posteraaaaaaaaaaaaaaaa.jpg', footer: 'Reply STOP to opt out' });
  expect(body.body).toContain('Happy Republic Day, {{1}}!');
  expect(body.body_examples).toEqual(['Asha', 'Republic Day sale: up to 26% off']);
});

test('Broadcast on an approved gallery template opens it in Template Broadcast', async ({ page }) => {
  await open(page, []);
  await page.evaluate(() => showTab('gallery'));
  await page.locator('#tgUpcoming [data-occasion=christmas]').getByRole('button', { name: 'Broadcast' }).click();
  await expect(page.locator('#view-meta')).toBeVisible();
  await expect(page.locator('.tpl-card.selected')).toContainText('christmas_2026_offer');
  await expect(page.locator('#rtHeaderHint')).toHaveText('⚠️ upload needed');
});
