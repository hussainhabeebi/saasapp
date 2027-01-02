// 👤 Profiles → 🔗 Chats, trips & quotes: a traveller's chats (leads), each chat's trips / quotes,
// linking another chat and unlinking one. Hermetic file:// — the worker is mocked with page.route.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pageUrl = 'file://' + path.resolve(__dirname, '../profiles.html') + '?client=7&token=t';
const iso = (d) => new Date(Date.now() + d * 864e5).toISOString().slice(0, 10);
const PROFILES = [{ id: 1, first_name: 'Fathima', last_name: 'Rahman', name: 'Fathima Rahman', whatsapp: '+919800000077', marketing_ok: true, next_birthday: null, docs: [] }];

async function open(page, { guest = false, query = '' } = {}) {
  const calls = [];
  let linked = [{ id: 101, name: 'Rashid K', phone: '+919800000001', stage: 'Quoted', relation: 'spouse', source: 'staff' }];
  await page.route('**/*', async (route) => {
    const req = route.request(), url = new URL(req.url());
    if (url.protocol === 'file:') return route.continue();
    const body = req.postData() ? req.postDataJSON() : null;
    calls.push({ path: url.pathname + url.search, method: req.method(), body });
    if (url.pathname.endsWith('/profiles') && req.method() === 'GET') return route.fulfill({ json: { today: iso(0), profiles: PROFILES } });
    if (url.pathname.endsWith('/profiles/reminders')) return route.fulfill({ json: { reminders: [] } });
    if (url.pathname.endsWith('/travellers/due')) return route.fulfill({ json: { rows: [] } });
    if (url.pathname.endsWith('/umrah-ops/plus/traveller')) return route.fulfill({ json: { bookings: [], visas: [] } });
    if (url.pathname.endsWith('/travellers/profile')) {
      if (guest) return route.fulfill({ status: 403, json: { error: 'Travellers are for travel agency accounts.' } });
      return route.fulfill({ json: {
        leads: linked,
        trips: [{ id: 9, lead_id: 101, package_name: 'Umrah 14N', destination: 'Makkah', status: 'quoted', currency: 'INR', sell_price: 85000, departure_date: iso(40), pax: 2 }],
        quotes: linked.some((l) => l.id === 102) ? [{ id: 3, lead_id: 102, ref: 'Q-3', status: 'sent', currency: 'AED', total: 1200 }] : [],
        suggested: linked.some((l) => l.id === 102) ? [] : [{ id: 102, name: 'Sara M', phone: '+919800000077', stage: 'New' }],
      } });
    }
    if (url.pathname.endsWith('/travellers/leads')) return route.fulfill({ json: { leads: [{ id: 101, name: 'Rashid K' }, { id: 103, name: 'Rashida P', phone: '+97150000003' }] } });
    if (url.pathname.endsWith('/travellers/link')) { linked = [...linked, { id: body.lead_id, name: body.lead_id === 102 ? 'Sara M' : 'Rashida P', phone: '', stage: '', relation: '', source: 'staff' }]; return route.fulfill({ json: { ok: true } }); }
    if (url.pathname.endsWith('/travellers/unlink')) { linked = linked.filter((l) => l.id !== body.lead_id); return route.fulfill({ json: { ok: true } }); }
    return route.abort();
  });
  await page.goto(pageUrl + (guest ? '&kind=guest' : '') + query, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#list .card')).toHaveCount(1);
  return calls;
}

test('a traveller\'s chats with their trips and quotes; link a suggested chat, search and link, unlink', async ({ page }) => {
  const calls = await open(page);
  await page.locator('#list .card').first().click();
  const box = page.locator('#pLinks');
  await expect(box).toContainText('Chats, trips & quotes');
  const chat = box.locator('.doc[data-lead="101"]');
  await expect(chat).toContainText('Rashid K');
  await expect(chat).toContainText("booker's spouse");
  await expect(box.locator('.doc[data-trip="9"]')).toContainText('Umrah 14N');
  await expect(box.locator('.doc[data-trip="9"]')).toContainText('INR 85,000');
  await expect(box.locator('.doc[data-trip="9"]')).toContainText('Quoted');
  // A chat on her own number is suggested: one tap links it and its quote shows.
  await box.locator('.doc', { hasText: 'Sara M' }).getByRole('button', { name: '＋ Link' }).click();
  await expect(box.locator('.doc[data-lead="102"]')).toBeVisible();
  await expect(box).toContainText('Quote Q-3');
  expect(calls.find((c) => c.path.endsWith('/travellers/link')).body).toEqual({ lead_id: 102, profile_id: 1 });
  // Search: chats already linked aren't offered again.
  await page.locator('#lkQ').fill('Rash');
  await expect(page.locator('#lkRes label')).toHaveCount(1);
  await page.locator('#lkRes label', { hasText: 'Rashida P' }).click();
  await expect(box.locator('.doc[data-lead="103"]')).toBeVisible();
  // Unlink.
  page.once('dialog', (d) => d.accept());
  await box.locator('.doc[data-lead="103"]').getByRole('button', { name: 'Unlink' }).click();
  await expect(box.locator('.doc[data-lead="103"]')).toHaveCount(0);
  expect(calls.find((c) => c.path.endsWith('/travellers/unlink')).body).toEqual({ lead_id: 103, profile_id: 1 });
});

test('?profile= opens that traveller straight away (link from a chat\'s Travellers panel)', async ({ page }) => {
  await open(page, { query: '&profile=1' });
  await expect(page.locator('#pOv')).toBeVisible();
  await expect(page.locator('#pLinks')).toContainText('Rashid K');
});

test('hospitality (guest) profiles: no chats section', async ({ page }) => {
  const calls = await open(page, { guest: true });
  await page.locator('#list .card').first().click();
  await expect(page.locator('#pOv')).toBeVisible();
  await expect(page.locator('#pLinks')).toBeEmpty();
  expect(calls.some((c) => c.path.includes('/travellers/profile'))).toBe(false);
});
