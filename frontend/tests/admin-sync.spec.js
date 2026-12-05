// Changes made in Leadvyne Admin reach a client's dashboard that is already open (syncAccountState):
// AI Reply switched off, a plan change / payment recorded, suspension. Hermetic file:// setup like
// billing-portal.spec.js — the mocked Worker answers change mid-test, as if an admin had acted.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dashboardUrl = 'file://' + path.resolve(__dirname, '../dashboard.html');
const WORKER = 'https://leadvyne-api-proxy.leadvyne.workers.dev';
const inDays = (n) => new Date(Date.now() + n * 86400000).toISOString();

const RECORD = { Id: 7, client_name: 'Acme', authentik_email: 'owner@acme.in', active: 'Yes', billing_provider: 'razorpay',
  plan_name: 'Basic', plan_tier: 'basic', plan_status: 'past_due', plan_renews_at: inDays(10) };

async function setup(page) {
  const state = { rec: { ...RECORD }, ai: { status: 'legacy', policy: 'legacy', allowed: true }, calls: [] };
  await page.route('**/*', async (route) => {
    const req = route.request(), url = req.url();
    if (url.startsWith('file://')) return route.continue();
    if (!url.startsWith(WORKER)) return route.abort();
    const p = new URL(url).pathname;
    state.calls.push(p);
    if (p === '/session/me') return route.fulfill({ json: { client_id: '7', client: state.rec } });
    if (p === '/billing/ai-reply-status') return route.fulfill({ json: state.ai });
    if (p === '/billing/plan-status') return route.fulfill({ json: { ok: true, plan_label: 'Basic', limits: {}, usage: { users: 1, channels: 1 }, modules: {} } });
    return route.fulfill({ json: { ok: true } });
  });
  await page.goto(dashboardUrl, { waitUntil: 'domcontentloaded' });
  await page.evaluate((r) => {
    document.getElementById('app').classList.add('show');
    document.getElementById('gate')?.style.setProperty('display', 'none');
    // @ts-ignore
    clientId = 7; clientRecord = { ...r }; sessionToken = 't'; myEmail = 'owner@acme.in';
    // @ts-ignore
    renderHomeBillingBanners(); renderTrustBadges();
  }, RECORD);
  return state;
}
// @ts-ignore
const sync = (page) => page.evaluate(() => syncAccountState({ force: true }));

test('AI Reply switched off by admin shows on Home without a reload', async ({ page }) => {
  const state = await setup(page);
  await expect(page.locator('#homeBillingBanners')).toContainText('Payment issue');
  await expect(page.locator('#homeBillingBanners')).not.toContainText('AI Reply is switched off');

  state.ai = { status: 'off', policy: 'legacy', allowed: false };
  await sync(page);
  await expect(page.locator('#homeBillingBanners')).toContainText('AI Reply is switched off');
  await expect(page.locator('#homeTrustRow')).toContainText('switched off by Leadvyne');

  state.ai = { status: 'legacy', policy: 'legacy', allowed: true };
  await sync(page);
  await expect(page.locator('#homeBillingBanners')).not.toContainText('AI Reply is switched off');
});

test('payment received / plan change in admin clears the payment banner and updates the record', async ({ page }) => {
  const state = await setup(page);
  await expect(page.locator('#homeBillingBanners')).toContainText('Payment issue');

  state.rec = { ...state.rec, plan_status: 'active', plan_tier: 'standard', plan_name: 'Standard' };
  await sync(page);
  await expect(page.locator('#homeBillingBanners')).not.toContainText('Payment issue');
  // @ts-ignore
  expect(await page.evaluate(() => clientRecord.plan_tier)).toBe('standard');
});

test('suspension shows as account inactive', async ({ page }) => {
  const state = await setup(page);
  state.rec = { ...state.rec, active: 'No' };
  await sync(page);
  await expect(page.locator('#homeTrustRow')).toContainText('account inactive');
});

test('coming back to the tab re-reads the account', async ({ page }) => {
  const state = await setup(page);
  state.calls.length = 0;
  await page.evaluate(() => { window.dispatchEvent(new Event('focus')); });
  await expect.poll(() => state.calls.includes('/session/me')).toBe(true);
});
