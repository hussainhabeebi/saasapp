// Lead Routing → 🤝 Hand ready buyers to their assigned person (cloudflare-worker/buyer-handoff.js).
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dashboardUrl = 'file://' + path.resolve(__dirname, '../dashboard.html');

async function boot(page, { industry = 'ecommerce', lead_routing = {} } = {}) {
  await page.route('**/*', route => route.request().url().startsWith('file://') ? route.continue() : route.fulfill({ json: { list: [] } }));
  await page.goto(dashboardUrl, { waitUntil: 'domcontentloaded' });
  await page.evaluate(({ industry, lead_routing }) => {
    // @ts-ignore
    clientId = 7; sessionToken = 't'; myEmail = 'boss@x.com';
    // @ts-ignore
    clientRecord = { Id: 7, industry, authentik_email: 'boss@x.com', team_emails: 'asha@x.com', lead_routing: JSON.stringify(lead_routing) };
    // @ts-ignore
    window.__saved = []; patchClient = async (f) => { window.__saved.push(f); clientRecord = { ...clientRecord, ...f }; };
    // @ts-ignore
    renderLeadRoutingSettings();
  }, { industry, lead_routing });
}

test('shown off by default for a non-travel account; Save keeps the other routing settings', async ({ page }) => {
  await boot(page, { lead_routing: { enabled: true, modes: ['roundrobin'], catchall: 'asha@x.com' } });
  const card = page.locator('#leadRoutingCard');
  await expect(card).toContainText('Hand ready buyers to their assigned person');
  await expect(card.locator('#lrBuyerHandoffEnabled')).not.toBeChecked();
  await page.evaluate(() => {
    document.getElementById('lrBuyerHandoffEnabled').checked = true;
    document.getElementById('lrBuyerHandoffMessage').value = '  {name} will help you, {customer}! ';
    // @ts-ignore
    saveLeadRouting();
  });
  // @ts-ignore
  await expect.poll(() => page.evaluate(() => window.__saved.length)).toBe(1);
  // @ts-ignore
  const saved = JSON.parse((await page.evaluate(() => window.__saved))[0].lead_routing);
  expect(saved.buyerHandoff).toEqual({ enabled: true, message: '{name} will help you, {customer}!' });
  expect(saved.enabled).toBe(true);
  expect(saved.catchall).toBe('asha@x.com');
  expect(saved.modes).toEqual(['roundrobin']);
  // re-rendered from the saved settings
  await expect(page.locator('#lrBuyerHandoffEnabled')).toBeChecked();
  await expect(page.locator('#lrBuyerHandoffMessage')).toHaveValue('{name} will help you, {customer}!');
});

test('turning it off saves enabled:false and drops an empty message', async ({ page }) => {
  await boot(page, { lead_routing: { buyerHandoff: { enabled: true, message: 'x' } } });
  await page.evaluate(() => {
    document.getElementById('lrBuyerHandoffEnabled').checked = false;
    document.getElementById('lrBuyerHandoffMessage').value = '';
    // @ts-ignore
    saveLeadRouting();
  });
  // @ts-ignore
  await expect.poll(() => page.evaluate(() => window.__saved.length)).toBe(1);
  // @ts-ignore
  expect(JSON.parse((await page.evaluate(() => window.__saved))[0].lead_routing).buyerHandoff).toEqual({ enabled: false });
});

test('not offered to travel agencies', async ({ page }) => {
  await boot(page, { industry: 'travel' });
  await expect(page.locator('#leadRoutingCard')).toContainText('Lead Routing');
  await expect(page.locator('#lrBuyerHandoffEnabled')).toHaveCount(0);
});

test('a teammate sees who sets it instead of an empty card', async ({ page }) => {
  await boot(page);
  await page.evaluate(() => {
    // @ts-ignore
    myEmail = 'asha@x.com'; renderLeadRoutingSettings();
  });
  const card = page.locator('#leadRoutingCard');
  await expect(card).toContainText('Hand ready buyers to their assigned person');
  await expect(card).toContainText('boss@x.com');
  await expect(card.locator('#lrBuyerHandoffEnabled')).toHaveCount(0);
});
