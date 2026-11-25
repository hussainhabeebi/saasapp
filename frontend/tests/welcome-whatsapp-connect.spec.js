// Welcome Setup → WhatsApp step. New-signup accounts (chatwoot_sso_mode 'auto') connect WhatsApp
// through Meta's popup (connectWhatsApp, 'welcome' context); existing accounts keep the Chatwoot button.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dashboardUrl = 'file://' + path.resolve(__dirname, '../dashboard.html');

async function setup(page, extra) {
  await page.route('**/*', route => new URL(route.request().url()).protocol === 'file:' ? route.continue() : route.fulfill({ json: { list: [], inboxes: [] } }));
  await page.goto(dashboardUrl, { waitUntil: 'domcontentloaded' });
  await page.evaluate(x => {
    // @ts-ignore
    clientId = '7'; myEmail = 'boss@x.com'; sessionToken = 'tok';
    // @ts-ignore
    clientRecord = { client_name: 'Acme', authentik_email: 'boss@x.com', chatwoot_account_id: '95', chatwoot_base: 'https://cw.test', ...x };
    // @ts-ignore
    window.__connect = []; connectWhatsApp = (m, c) => window.__connect.push([m, c]);
    // @ts-ignore
    window.__sso = 0; openChatwootSso = () => { window.__sso++; };
  }, extra);
  // @ts-ignore
  await page.evaluate(async () => { openModal('modalWelcomeSetup'); await showWelcomeWhatsappStep(); });
}

test('new-signup account: the step connects WhatsApp through Facebook, no Chatwoot login', async ({ page }) => {
  await setup(page, { chatwoot_sso_mode: 'auto' });
  const btn = page.locator('#wsOpenChatwootBtn');
  await expect(btn).toHaveText('Connect WhatsApp');
  await expect(page.locator('#wsWaNote')).toContainText('Facebook window');
  await expect(page.locator('#wsIveConnectedBtn')).toHaveCSS('display', 'none');
  await page.evaluate(() => document.getElementById('wsOpenChatwootBtn').click());
  // @ts-ignore
  expect(await page.evaluate(() => window.__connect)).toEqual([['wsWaMsg', 'welcome']]);
  // @ts-ignore
  expect(await page.evaluate(() => window.__sso)).toBe(0);
});

test('existing account: the step keeps the Chatwoot button', async ({ page }) => {
  await setup(page, {});
  await expect(page.locator('#wsOpenChatwootBtn')).toHaveText('Open app.aiingo.com →');
  await expect(page.locator('#wsWaNote')).toContainText('app.aiingo.com');
  await page.evaluate(() => document.getElementById('wsOpenChatwootBtn').click());
  // @ts-ignore
  expect(await page.evaluate(() => window.__connect.length)).toBe(0);
});
