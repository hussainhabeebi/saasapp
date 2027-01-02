// Admin → "Log in as client": dashboard.html#imp=<token> (lv-impersonate.js) uses the 1-hour owner
// session, shows the support-view bar, and Exit puts this browser's own session back.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dashboardUrl = 'file://' + path.resolve(__dirname, '../dashboard.html');
const tokenFor = (exp) => Buffer.from(JSON.stringify({ cid: '7', email: 'boss@x.com', exp, imp: 1 })).toString('base64') + '.sig';

async function stub(page, tok) {
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.protocol === 'file:') return route.continue();
    if (url.pathname === '/session/me') {
      const sent = (route.request().headers().authorization || '').slice(7);
      return sent === tok
        ? route.fulfill({ json: { client_id: '7', client: { Id: 7, client_name: 'Acme Travels', authentik_email: 'boss@x.com' }, session_token: tok, email: 'boss@x.com', impersonating: true } })
        : route.fulfill({ json: { client_id: '3', client: { Id: 3, client_name: 'Mine' }, session_token: sent, email: 'me@x.com' } });
    }
    return route.abort();
  });
}

test('support view: bar shown, session swapped, Exit restores the old one', async ({ page }) => {
  const tok = tokenFor(Math.floor(Date.now() / 1000) + 3600);
  await stub(page, tok);
  await page.goto(dashboardUrl, { waitUntil: 'domcontentloaded' });
  await page.evaluate(() => { localStorage.setItem('lv_session', 'mine'); localStorage.setItem('lv_cid', '3'); localStorage.setItem('lv_me_email', 'me@x.com'); });
  await page.goto('about:blank');
  await page.goto(dashboardUrl + '#imp=' + encodeURIComponent(tok) + '&name=Acme%20Travels', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#lv-imp-bar')).toContainText('signed in as Acme Travels');
  expect(page.url()).not.toContain('imp=');
  expect(await page.evaluate(() => [localStorage.getItem('lv_session'), localStorage.getItem('lv_cid')])).toEqual([tok, '7']);
  await Promise.all([page.waitForURL(/admin\.html/), page.locator('#lv-imp-exit').click()]);
  expect(await page.evaluate(() => [localStorage.getItem('lv_session'), localStorage.getItem('lv_cid'), localStorage.getItem('lv_me_email'), localStorage.getItem('lv_imp')])).toEqual(['mine', '3', 'me@x.com', null]);
});

test('an expired support session is dropped and the old session comes back', async ({ page }) => {
  await stub(page, 'x');
  await page.goto(dashboardUrl, { waitUntil: 'domcontentloaded' });
  await page.evaluate((t) => {
    localStorage.setItem('lv_imp_backup', JSON.stringify({ lv_session: 'mine', lv_cid: '3', lv_me_email: 'me@x.com', lv_cached_name: null }));
    localStorage.setItem('lv_imp', JSON.stringify({ name: 'Acme', exp: Math.floor(Date.now() / 1000) - 5 }));
    localStorage.setItem('lv_session', t);
  }, tokenFor(1));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.locator('#lv-imp-bar')).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('lv_session'))).toBe('mine');
});
