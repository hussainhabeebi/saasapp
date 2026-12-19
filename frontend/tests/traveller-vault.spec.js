// 🧳 Traveller Vault on the pages: the Travellers panel in the Chats contact sidebar (travellers-chat.js)
// and 📋 Documents due on the Profiles page (profiles.html). Hermetic file:// — the worker is mocked.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const chatsUrl = 'file://' + path.resolve(__dirname, '../chats.html') + '?client=48&token=t';
const profilesUrl = 'file://' + path.resolve(__dirname, '../profiles.html') + '?client=48&token=t';
const iso = (d) => new Date(Date.now() + d * 864e5).toISOString().slice(0, 10);
const minsAgo = (m) => new Date(Date.now() - m * 60000).toISOString();
const MESSAGES = [{ role: 'user', content: 'Passport attached', ts: minsAgo(5) }];
const LEAD = { Id: 7, ClientId: '48', Name: 'Rashid K', Phone: '919800000001', ConversationID: '55', LastMsgAt: minsAgo(5), ConvHistory: JSON.stringify(MESSAGES) };
const PANEL = {
  lead: { id: 7, name: 'Rashid K', phone: '919800000001' },
  trip: { depart: iso(40), ret: iso(54), destination: 'Umrah', has_dates: true },
  settings: {},
  travellers: [
    { id: 1, name: 'Rashid K', relation: 'self', docs: [{ id: 11, type: 'passport', number_masked: '•••••321', expiry_date: iso(2000), status: 'valid', verified: true }], notes: '' },
    { id: 2, name: 'Khadeeja', relation: 'parent', docs: [], notes: '♿ Needs a wheelchair' },
  ],
  readiness: { required: ['passport', 'photo', 'vaccination'], total: 2, ready: 0, missing_count: 5, travellers: [
    { profile_id: 1, name: 'Rashid K', age: 46, items: [{ type: 'passport', label: 'Passport', state: 'ok' }, { type: 'photo', label: 'Passport-size photo', state: 'missing' }, { type: 'vaccination', label: 'Vaccination certificate', state: 'missing' }], issues: [], missing: ['photo', 'vaccination'] },
    { profile_id: 2, name: 'Khadeeja', age: null, items: [{ type: 'passport', label: 'Passport', state: 'missing' }, { type: 'photo', label: 'Passport-size photo', state: 'missing' }, { type: 'vaccination', label: 'Vaccination certificate', state: 'missing' }],
      issues: [{ level: 'warn', code: 'name_mismatch', message: 'Name on the passport differs from the profile.' }], missing: ['passport', 'photo', 'vaccination'] },
  ] },
  captures: [{ id: 31, kind: 'photo', label: 'photo', status: 'pending', note: 'Pick the traveller this belongs to.', profile_id: null, media_url: 'https://cw.test/photo.jpg', name: '', number_masked: '', warnings: [] }],
  suggestions: [{ id: 41, profile_id: null, field: 'meal', field_label: 'Meal preference', value: 'Vegetarian', hint: 'us', quote: 'we are vegetarian', status: 'pending' }],
};

async function openChats(page, { industry = 'travel' } = {}) {
  const calls = [];
  await page.route('**/*', async (route) => {
    const req = route.request(), url = new URL(req.url());
    if (url.protocol === 'file:') return route.continue();
    if (url.pathname.startsWith('/travellers/')) calls.push({ path: url.pathname + url.search, body: req.postData() ? req.postDataJSON() : null });
    if (url.pathname.endsWith('/session/me')) return route.fulfill({ json: { email: 'anu@x.test', client: { authentik_email: 'owner@x.test', industry } } });
    if (/\/nocodb\/api\/v2\/tables\/[^/]+\/records$/.test(url.pathname)) return route.fulfill({ json: { list: [LEAD] } });
    if (url.pathname.endsWith('/chat/messages')) return route.fulfill({ json: { messages: MESSAGES } });
    if (url.pathname.endsWith('/travellers/lead')) return industry === 'travel' ? route.fulfill({ json: PANEL }) : route.fulfill({ status: 403, json: { error: 'no' } });
    if (url.pathname.endsWith('/travellers/chase')) return route.fulfill({ json: { results: [{ lead_id: 7, status: 'sent' }], sent: 1 } });
    if (url.pathname.startsWith('/travellers/')) return route.fulfill({ json: { ok: true } });
    return route.abort();
  });
  await page.goto(chatsUrl, { waitUntil: 'domcontentloaded' });
  await page.locator('#list .contact', { hasText: 'Rashid K' }).click();
  await expect(page.locator('#thread .bubble-row')).toHaveCount(1);
  await page.evaluate(() => toggleInfo(true));
  return calls;
}

test('chat sidebar: travellers with what is missing, a document to place, a suggestion, actions', async ({ page }) => {
  const calls = await openChats(page);
  const box = page.locator('#tvInfo');
  await expect(box.locator('h4').first()).toContainText('0/2 ready');
  await expect(box.locator('.tv-card', { hasText: 'Rashid K' }).first().locator('.tv-chip')).toHaveText([/✅ Passport/, /❌ Passport-size photo missing/, /❌ Vaccination certificate missing/]);
  await expect(box.locator('.tv-card', { hasText: 'Khadeeja' }).first()).toContainText('Name on the passport differs');
  await expect(box.locator('.tv-card', { hasText: 'Khadeeja' }).first()).toContainText('Needs a wheelchair');
  // The photo the system was unsure about → staff pick Khadeeja.
  await box.locator('#tvCap31').selectOption('2');
  await box.locator('.tv-card', { hasText: 'Needs a traveller' }).getByRole('button', { name: 'Save' }).click();
  await expect.poll(() => calls.find((c) => c.path === '/travellers/capture')?.body).toEqual({ id: 31, profile_id: 2 });
  // Suggestion for an unknown traveller → pick one, then save.
  await box.locator('#tvSug41').selectOption('1');
  await box.locator('.tv-card', { hasText: 'Vegetarian' }).getByRole('button', { name: 'Save' }).click();
  await expect.poll(() => calls.find((c) => c.path === '/travellers/suggestion')?.body).toEqual({ id: 41, action: 'accept', profile_id: 1 });
  // Ask for what is missing.
  await box.getByRole('button', { name: /Ask for missing documents \(5\)/ }).click();
  await expect.poll(() => calls.find((c) => c.path === '/travellers/chase')?.body).toEqual({ lead_ids: [7] });
});

test('chat sidebar: add a traveller from the form', async ({ page }) => {
  const calls = await openChats(page);
  await page.locator('#tvInfo').getByRole('button', { name: '＋ Add traveller' }).click();
  const form = page.locator('#tvForm form');
  await form.locator('[name=first_name]').fill('Ayaan');
  await form.locator('[name=relation]').selectOption('child');
  await form.getByRole('button', { name: 'Add' }).click();
  await expect.poll(() => calls.find((c) => c.path === '/travellers/add')?.body).toMatchObject({ lead_id: 7, first_name: 'Ayaan', relation: 'child' });
});

test('not a travel agency: no Travellers panel', async ({ page }) => {
  const calls = await openChats(page, { industry: 'general' });
  await expect(page.locator('#infoPanel h4').first()).toBeVisible();
  await expect(page.locator('#tvInfo')).toHaveCount(0);
  expect(calls.length).toBe(0);
});

test('profiles: 📋 Documents due lists bookers and chases them; closed windows get a WhatsApp link', async ({ page }) => {
  const calls = [];
  await page.route('**/*', async (route) => {
    const req = route.request(), url = new URL(req.url());
    if (url.protocol === 'file:') return route.continue();
    calls.push({ path: url.pathname + url.search, body: req.postData() ? req.postDataJSON() : null });
    if (url.pathname.endsWith('/profiles')) return route.fulfill({ json: { today: iso(0), profiles: [] } });
    if (url.pathname.endsWith('/profiles/reminders')) return route.fulfill({ json: { reminders: [] } });
    if (url.pathname.endsWith('/travellers/due')) return route.fulfill({ json: { rows: [
      { lead_id: 7, name: 'Rashid K', phone: '919800000001', trip: { depart: iso(40), ret: iso(54), destination: 'Umrah' }, total: 2, ready: 0, missing_count: 5, issue_count: 1, window_open: true,
        travellers: [{ name: 'Rashid K', missing: ['photo', 'vaccination'], issues: [] }, { name: 'Khadeeja', missing: ['passport'], issues: ['Name differs'] }] },
      { lead_id: 8, name: 'Anu', phone: '971500000000', trip: { depart: '', destination: '' }, total: 1, ready: 0, missing_count: 1, issue_count: 0, window_open: false,
        travellers: [{ name: 'Anu', missing: ['passport'], issues: [] }] },
    ] } });
    if (url.pathname.endsWith('/travellers/chase')) return route.fulfill({ json: { sent: 1, results: [{ lead_id: 7, status: 'sent' }, { lead_id: 8, status: 'window_closed', wa_link: 'https://wa.me/971500000000?text=hi' }] } });
    return route.abort();
  });
  await page.goto(profilesUrl, { waitUntil: 'domcontentloaded' });
  await page.locator('#tabs button', { hasText: 'Documents due' }).click();
  await expect(page.locator('#list .card')).toHaveCount(2);
  await expect(page.locator('#list .card', { hasText: 'Rashid K' })).toContainText('Khadeeja — missing passport — ⚠ Name differs');
  page.once('dialog', (d) => d.accept());
  await page.getByRole('button', { name: 'Chase all (2)' }).click();
  await expect.poll(() => calls.find((c) => c.path === '/travellers/chase')?.body).toEqual({ lead_ids: [7, 8] });
  await expect(page.locator('#list')).toContainText('Rashid K — 📨 sent');
  await expect(page.locator('#list a[href^="https://wa.me/971500000000"]')).toHaveText('send from WhatsApp');
});
