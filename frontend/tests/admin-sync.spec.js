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
  plan_name: 'Basic', plan_tier: 'basic', plan_status: 'active', plan_renews_at: inDays(10) };

async function setup(page, recOver = {}) {
  const state = { rec: { ...RECORD, ...recOver }, ai: { status: 'legacy', policy: 'legacy', allowed: true }, calls: [] };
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
    renderHomeBillingBanners(); renderTrustBadges(); renderSiteNotice();
  }, state.rec);
  return state;
}
// @ts-ignore
const sync = (page) => page.evaluate(() => syncAccountState({ force: true }));

test('AI agents switched off by admin show on every page without a reload', async ({ page }) => {
  const state = await setup(page);
  await expect(page.locator('#siteNotice')).toBeHidden();

  state.ai = { status: 'off', policy: 'legacy', allowed: false };
  await sync(page);
  await expect(page.locator('#siteNotice')).toContainText('AI agents are off');
  await expect(page.locator('#homeTrustRow')).toContainText('switched off by Leadvyne');

  state.ai = { status: 'legacy', policy: 'legacy', allowed: true };
  await sync(page);
  await expect(page.locator('#siteNotice')).toBeHidden();
});

test('payment received / plan change in admin clears the payment banner and updates the record', async ({ page }) => {
  const state = await setup(page, { plan_status: 'past_due' });
  await expect(page.locator('#siteNotice')).toContainText('Payment failed');

  state.rec = { ...state.rec, plan_status: 'active', plan_tier: 'standard', plan_name: 'Standard' };
  await sync(page);
  await expect(page.locator('#siteNotice')).toBeHidden();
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

test('trial expired shows site-wide, on any page, with a See plans button', async ({ page }) => {
  const state = await setup(page);
  state.ai = { status: 'expired', policy: 'new', allowed: false };
  await sync(page);
  await page.evaluate(() => { document.querySelectorAll('.page').forEach((p) => p.classList.add('hidden')); document.getElementById('pageBilling').classList.remove('hidden'); });
  await expect(page.locator('#siteNotice')).toBeVisible();
  await expect(page.locator('#siteNotice')).toContainText('Your trial has expired');
  await expect(page.locator('#siteNotice button')).toHaveText('See plans');
});

test('admin banner setting: forced preset, custom message, and hide', async ({ page }) => {
  const state = await setup(page);
  state.rec = { ...state.rec, dashboard_notice: 'ai_off' };
  await sync(page);
  await expect(page.locator('#siteNotice')).toContainText('AI agents are off');

  state.rec = { ...state.rec, dashboard_notice: 'custom', dashboard_notice_text: 'Maintenance tonight 10–11 pm' };
  await sync(page);
  await expect(page.locator('#siteNotice')).toContainText('Maintenance tonight 10–11 pm');

  state.ai = { status: 'off', policy: 'legacy', allowed: false };
  state.rec = { ...state.rec, dashboard_notice: 'none', dashboard_notice_text: '' };
  await sync(page);
  await expect(page.locator('#siteNotice')).toBeHidden();
});

test('payment pending: Razorpay subscription created but not paid yet', async ({ page }) => {
  await setup(page, { plan_status: '', razorpay_status: 'created', razorpay_subscription_id: 'sub_1', razorpay_short_url: 'https://rzp.io/i/x' });
  await expect(page.locator('#siteNotice')).toContainText('Payment pending');
  await expect(page.locator('#siteNotice button.hb-action')).toHaveText('Complete payment');
});

test('trial running shows days left on every page and can be hidden for the day', async ({ page }) => {
  await setup(page, { plan_status: 'trialing', plan_renews_at: inDays(2) });
  await expect(page.locator('#siteNotice')).toContainText('Free trial — 2 days left');
  await page.locator('#siteNotice .hb-close').click();
  await expect(page.locator('#siteNotice')).toBeHidden();
});

test('Travel Agencies get the alert banner on Travel home too', async ({ page }) => {
  const state = await setup(page, { industry: 'travel', plan_status: 'unpaid' });
  await page.evaluate(() => { document.querySelectorAll('.page').forEach((p) => p.classList.add('hidden')); });
  await expect(page.locator('#siteNotice')).toBeVisible();
  await expect(page.locator('#siteNotice')).toContainText('Payment failed');
  state.ai = { status: 'expired', policy: 'new', allowed: false };
  await sync(page);
  await expect(page.locator('#siteNotice')).toContainText('Your trial has expired');
  await expect(page.locator('#siteNotice')).toContainText('Payment failed');
});

test('admin can force Payment pending for one client', async ({ page }) => {
  await setup(page, { dashboard_notice: 'payment_pending', dashboard_notice_text: 'Your invoice INV-204 is awaiting payment.' });
  await expect(page.locator('#siteNotice')).toContainText('Payment pending');
  await expect(page.locator('#siteNotice')).toContainText('INV-204');
});
