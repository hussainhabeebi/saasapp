// Campaigns page (broadcast.html) — image-header and carousel templates: create form and
// Template Broadcast send. Hermetic: file://, every Worker request answered by the stub below.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pageUrl = 'file://' + path.resolve(__dirname, '../broadcast.html');
const now = Date.now();
const iso = (ms) => new Date(ms).toISOString();
// 1×1 PNG
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const png = (name) => ({ name, mimeType: 'image/png', buffer: PNG });

const LEADS = [
  { Id: 1, Name: 'Asha', Phone: '919800000001', Stage: 'new', LastMsgAt: iso(now - 3 * 86400e3) },
  { Id: 2, Name: 'Ravi', Phone: '919800000002', Stage: 'new', LastMsgAt: iso(now - 5 * 86400e3) },
];
const CAROUSEL = { name: 'summer_rooms', status: 'APPROVED', language: 'en', category: 'MARKETING', components: [
  { type: 'BODY', text: 'Hi {{1}}, our summer picks' },
  { type: 'CAROUSEL', cards: [
    { components: [{ type: 'HEADER', format: 'IMAGE' }, { type: 'BODY', text: 'Deluxe for {{1}}' }, { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Book' }] }] },
    { components: [{ type: 'HEADER', format: 'IMAGE' }, { type: 'BODY', text: 'Suite' }, { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Book' }] }] },
  ] },
] };
const IMAGE_TPL = { name: 'diwali_sale', status: 'APPROVED', language: 'en', category: 'MARKETING', components: [
  { type: 'HEADER', format: 'IMAGE' }, { type: 'BODY', text: 'Hello {{1}}, 20% off today' },
] };

async function open(page, calls) {
  let up = 0;
  await page.addInitScript(() => { localStorage.setItem('lv_cid', '42'); localStorage.setItem('lv_session', 'tok'); });
  await page.route('**/*', async (route) => {
    const req = route.request(), url = req.url();
    if (url.startsWith('file://')) return route.continue();
    const json = (body) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (url.includes('/records/42')) return json({ Id: 42, client_name: 'Acme Travel', industry: 'travel', chatwoot_inbox_id: 5 });
    if (url.includes('/records?where=(ClientId')) return json({ list: LEADS, pageInfo: { isLastPage: true } });
    if (url.includes('/broadcast/media/')) return route.fulfill({ status: 200, contentType: 'image/png', body: PNG });
    if (url.endsWith('/broadcast/media') && req.method() === 'POST') { up++; return json({ ok: true, key: `bcmedia/42/k${up}aaaaaaaaaaaaaaaaaaa.png`, format: 'IMAGE', url: `https://w.test/broadcast/media/bcmedia/42/k${up}aaaaaaaaaaaaaaaaaaa.png` }); }
    if (url.includes('/broadcast/template-media')) return json({ ok: true, media: { summer_rooms: { cards: ['https://w.test/broadcast/media/a.png', 'https://w.test/broadcast/media/b.png'] } } });
    if (url.includes('/broadcast/templates') && req.method() === 'GET') return json({ ok: true, templates: [CAROUSEL, IMAGE_TPL] });
    if (req.method() === 'POST' && (url.endsWith('/broadcast/templates') || url.endsWith('/broadcast/jobs'))) { calls.push({ url, body: req.postDataJSON() }); return json({ ok: true, job: { id: 1 } }); }
    return json({});
  });
  await page.goto(pageUrl);
  await expect(page.locator('#main')).toBeVisible();
}

test('create a carousel: two cards with uploaded images and matching buttons', async ({ page }) => {
  const calls = [];
  await open(page, calls);
  await page.evaluate(() => showTab('templates'));
  await page.locator('#tplKindSeg button[data-k=carousel]').click();
  await expect(page.locator('#tplHeaderTypeWrap')).toBeHidden();
  await page.fill('#newTplName', 'summer_rooms');
  await page.fill('#newTplBody', 'Hi {{1}}, our summer picks');
  await expect(page.locator('#tplExamplesWrap')).toBeVisible();
  await page.fill('#newTplExamples', 'Asha');
  for (const i of [0, 1]) {
    await page.setInputFiles(`#tplCardFile${i}`, png(`c${i}.png`));
    await expect(page.locator(`#tplCardThumb${i} img`)).toBeVisible();
    const card = page.locator('.rt-card').nth(i);
    await card.locator('textarea').fill(i ? 'Suite' : 'Deluxe room');
    await card.locator('input[placeholder="Button text"]').first().fill('Book');
  }
  await expect(page.locator('#createPreview .car .bub')).toHaveCount(2);
  await page.getByRole('button', { name: 'Submit to Meta' }).click();
  await expect(page.locator('#createMsg')).toContainText('Submitted');
  const body = calls[0].body;
  expect(body.kind).toBe('carousel');
  expect(body.media_format).toBe('IMAGE');
  expect(body.body_examples).toEqual(['Asha']);
  expect(body.cards).toEqual([
    { media_key: 'bcmedia/42/k1aaaaaaaaaaaaaaaaaaa.png', body: 'Deluxe room', buttons: [{ type: 'QUICK_REPLY', text: 'Book', url: '' }] },
    { media_key: 'bcmedia/42/k2aaaaaaaaaaaaaaaaaaa.png', body: 'Suite', buttons: [{ type: 'QUICK_REPLY', text: 'Book', url: '' }] },
  ]);
});

test('create an image-header template with a website button', async ({ page }) => {
  const calls = [];
  await open(page, calls);
  await page.evaluate(() => showTab('templates'));
  await page.fill('#newTplName', 'diwali_sale');
  await page.fill('#newTplBody', 'Hello, 20% off today');
  await page.selectOption('#newTplHeaderType', 'IMAGE');
  await page.getByRole('button', { name: 'Submit to Meta' }).click();
  await expect(page.locator('#createMsg')).toContainText('Upload the header image');
  await page.setInputFiles('#tplHeaderFile', png('h.png'));
  await expect(page.locator('#createPreview img')).toBeVisible();
  await page.selectOption('#tplBtnType0', 'URL');
  await page.fill('#tplBtn0', 'Shop now');
  await page.fill('#tplBtnVal0', 'https://shop.example/sale');
  await page.getByRole('button', { name: 'Submit to Meta' }).click();
  await expect(page.locator('#createMsg')).toContainText('Submitted');
  const b = calls[0].body;
  expect(b.header_format).toBe('IMAGE');
  expect(b.header_media_key).toBe('bcmedia/42/k1aaaaaaaaaaaaaaaaaaa.png');
  expect(b.buttons[0]).toMatchObject({ type: 'URL', text: 'Shop now', url: 'https://shop.example/sale' });
});

test('broadcast a carousel: saved card images, personalised card variable, sent by phone', async ({ page }) => {
  const calls = [];
  await open(page, calls);
  await page.evaluate(() => showTab('meta'));
  const card = page.locator('.tpl-card', { hasText: 'summer_rooms' });
  await expect(card.locator('.badge.purple')).toContainText('2 cards');
  await card.click();
  await expect(page.locator('#rtCardHint0')).toHaveText('✓ ready');
  await expect(page.locator('#richPreview .car .bub')).toHaveCount(2);
  await page.fill('#var1', '{{name}}');
  await page.fill('#rtCardVar0_1', '{{name}}');
  await page.evaluate(() => { selectAllMeta(); });
  page.on('dialog', (d) => d.accept());
  await page.locator('#tplSendBtn').click();
  // Sending runs on the server (/broadcast/jobs): one job for both leads, personalised per lead there.
  await expect(page.locator('#tplSendStatus')).toContainText('Scheduled');
  expect(calls.length).toBe(1);
  const b = calls[0].body;
  expect(b.rich).toBe(true);
  expect(b.template.name).toBe('summer_rooms');
  expect(b.vars).toEqual(['{{name}}']);
  expect(b.recipients.map((r) => r.phone)).toEqual(['919800000001', '919800000002']);
  expect(b.recipients[0]).toMatchObject({ lead_id: 1, name: 'Asha' });
  expect(b.cards.map((c) => c.media_url)).toEqual(['https://w.test/broadcast/media/a.png', 'https://w.test/broadcast/media/b.png']);
  expect(b.cards[0].vars).toEqual(['{{name}}']);
});

test('image template without a saved image asks for one before sending', async ({ page }) => {
  const calls = [];
  await open(page, calls);
  await page.evaluate(() => showTab('meta'));
  await page.locator('.tpl-card', { hasText: 'diwali_sale' }).click();
  await expect(page.locator('#rtHeaderHint')).toHaveText('⚠️ upload needed');
  await page.evaluate(() => { selectAllMeta(); });
  let alertText = '';
  page.once('dialog', (d) => { alertText = d.message(); d.accept(); });
  await page.locator('#tplSendBtn').click();
  await expect.poll(() => alertText).toContain('Upload the header image');
  await page.setInputFiles('#rtHeaderFile', png('h.png'));
  await expect(page.locator('#rtHeaderHint')).toHaveText('✓ ready');
  await expect(page.locator('#richPreview img')).toBeVisible();
  page.on('dialog', (d) => d.accept());
  await page.locator('#tplSendBtn').click();
  await expect(page.locator('#tplSendStatus')).toContainText('Scheduled');
  expect(calls[0].body.header_media_url).toBe('https://w.test/broadcast/media/bcmedia/42/k1aaaaaaaaaaaaaaaaaaa.png');
});
