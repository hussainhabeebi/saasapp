// Settings → Bot Persona → 📚 Learned answers + 🗣️ How your team writes (worker handleAirAnswers).
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dashboardUrl = 'file://' + path.resolve(__dirname, '../dashboard.html');
const DATA = {
  enabled: true, learning: true, langs: { en: 'English', manglish: 'Manglish' },
  style: { text: 'Short and warm', enabled: false, edited: false, messages: 40, updated_at: '2026-12-20T00:00:00Z' },
  answers: [
    { id: 1, kind: 'answer', questions: ['How many kg?', 'baggage ethra?'], answer: '30 kg 👍 <img src=x onerror=window.__x=1>', wordings: {}, lang: 'en', topic: 'baggage', sensitive: false, status: 'new', expires_at: '', staff_name: 'Saheer', created_at: '2026-12-20T00:00:00Z', confirms: 2, uses: 0 },
    { id: 2, kind: 'conflict', questions: ['Lounge?'], answer: 'AED 90', current: 'AED 80', wordings: {}, lang: 'en', topic: '', sensitive: true, status: 'new', expires_at: '', staff_name: '', created_at: '2026-12-21T00:00:00Z', confirms: 1, uses: 0 },
    { id: 3, kind: 'answer', questions: ['Open Sunday?'], answer: 'Yes, 10 to 4', wordings: { manglish: 'athe, 10 to 4' }, lang: 'en', topic: '', sensitive: false, status: 'approved', expires_at: '', staff_name: 'Anu', created_at: '2026-12-01T00:00:00Z', confirms: 1, uses: 14 },
  ],
};
async function setup(page, data = DATA) {
  const posts = [];
  await page.route('**/*', route => {
    const u = new URL(route.request().url());
    if (u.protocol === 'file:') return route.continue();
    if (u.pathname === '/live-travel/airindia/answers') {
      if (route.request().method() === 'POST') posts.push(JSON.parse(route.request().postData() || '{}'));
      const last = posts.at(-1);
      return route.fulfill({ json: last?.action === 'approve' ? { ...data, answers: data.answers.map(a => a.id === last.id ? { ...a, status: 'approved' } : a) } : data });
    }
    return route.fulfill({ json: { list: [] } });
  });
  await page.goto(dashboardUrl, { waitUntil: 'domcontentloaded' });
  await page.evaluate(() => {
    // @ts-ignore
    clientId = '7'; myEmail = 'boss@x.com'; sessionToken = 'tok'; clientRecord = { client_name: 'ABC', industry: 'travel', bot_config: '{}' };
    // @ts-ignore
    populateBotBehaviorPage();
    // Only the card is under test: show it whatever page it sits on.
    for (let el = document.getElementById('airAnsCard').parentElement; el; el = el.parentElement) { el.classList.remove('hidden'); if (getComputedStyle(el).display === 'none') el.style.display = 'block'; }
  });
  return posts;
}
test('answers wait for approval; approve, edit, filter and tone', async ({ page }) => {
  const posts = await setup(page), card = page.locator('#airAnsCard');
  await expect(card).toBeVisible();
  await expect(page.locator('#airAnsWaiting')).toHaveText('— 2 waiting for approval');
  await expect(card.locator('[data-air-id="1"]')).toContainText('also: baggage ethra?');
  await expect(card.locator('[data-air-id="2"]')).toContainText('Now: AED 80');
  await expect(card.locator('[data-air-id="3"]')).toContainText('used 14×');
  // @ts-ignore
  expect(await page.evaluate(() => window.__x)).toBeUndefined();
  if (process.env.SHOT) await card.screenshot({ path: process.env.SHOT });
  await card.locator('[data-air-id="1"] [data-air-act="edit"]').dispatchEvent('click');
  await card.locator('[data-air-a]').fill('30 kg check-in');
  await card.locator('[data-air-act="save"]').dispatchEvent('click');
  await expect.poll(() => posts.at(-1)).toEqual({ action: 'edit', id: 1, question: 'How many kg?', answer: '30 kg check-in' });
  await card.locator('[data-air-id="1"] [data-air-act="approve"]').dispatchEvent('click');
  await expect(page.locator('#airAnsWaiting')).toHaveText('— 1 waiting for approval');
  await page.locator('#airAnsFilter').selectOption('approved');
  await expect(card.locator('[data-air-id]')).toHaveCount(2);
  await page.locator('#airStyleOn').selectOption('Yes');
  await page.locator('#airStyleSave').dispatchEvent('click');
  await expect.poll(() => posts.at(-1)).toEqual({ action: 'style', style: 'Short and warm', enabled: true });
});
test('hidden for other chat styles', async ({ page }) => {
  await setup(page, { enabled: false, answers: [] });
  await page.waitForTimeout(300);
  await expect(page.locator('#airAnsCard')).toBeHidden();
});
