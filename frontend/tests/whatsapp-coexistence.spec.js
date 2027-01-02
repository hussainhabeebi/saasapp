// Connect WhatsApp: asks Meta for coexistence (numbers on the WhatsApp Business app) like Chatwoot,
// finishes with only a business account id for those, and takes Meta app settings from the Worker.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dashboardUrl = 'file://' + path.resolve(__dirname, '../dashboard.html');

async function setup(page) {
  const posted = [];
  await page.route('**/*', async route => {
    const u = new URL(route.request().url());
    if (u.protocol === 'file:') return route.continue();
    if (u.pathname === '/channels/meta-config') return route.fulfill({ json: { app_id: '111', config_id: '222', api_version: 'v26.0' } });
    if (u.pathname === '/channels/whatsapp/connect') { posted.push(JSON.parse(route.request().postData())); return route.fulfill({ json: { ok: true, chatwoot_inbox_id: '5', waba_id: 'W1', wa_phone_id: 'P1' } }); }
    return route.fulfill({ json: { list: [], inboxes: [] } });
  });
  await page.goto(dashboardUrl, { waitUntil: 'domcontentloaded' });
  await page.evaluate(() => {
    // @ts-ignore
    clientId = '7'; sessionToken = 'tok'; clientRecord = { client_name: 'Acme' };
  });
  return posted;
}

test('the button asks Meta for coexistence, with the configuration id', async ({ page }) => {
  await setup(page);
  const opts = await page.evaluate(() => {
    let captured = null;
    // @ts-ignore
    window.FB = { login: (cb, o) => { captured = o; } };
    // @ts-ignore
    connectWhatsApp('wsWaMsg', 'welcome');
    return captured;
  });
  expect(opts.extras.featureType).toBe('whatsapp_business_app_onboarding');
  expect(opts.extras.sessionInfoVersion).toBe('3');
});

test('a coexistence finish (business account id only) completes and tells the Worker', async ({ page }) => {
  const posted = await setup(page);
  await page.evaluate(() => {
    // @ts-ignore
    _waSignupData = { code: 'c0de', waba_id: 'W1', phone_number_id: '', is_coexistence: true, msgElId: 'wsWaMsg', context: 'welcome' };
    // @ts-ignore
    _maybeFinishWaSignup();
  });
  await expect.poll(() => posted.length).toBe(1);
  expect(posted[0]).toEqual({ code: 'c0de', waba_id: 'W1', phone_number_id: '', is_coexistence: true });
});

test('a new number finishes exactly as before (no coexistence flag sent)', async ({ page }) => {
  const posted = await setup(page);
  await page.evaluate(() => {
    // @ts-ignore
    _waSignupData = { code: 'c0de', waba_id: 'W1', phone_number_id: 'P1', is_coexistence: false, msgElId: 'wsWaMsg', context: 'welcome' };
    // @ts-ignore
    _maybeFinishWaSignup();
  });
  await expect.poll(() => posted.length).toBe(1);
  expect(posted[0]).toEqual({ code: 'c0de', waba_id: 'W1', phone_number_id: 'P1' });
});

test('Meta app id, configuration id and version come from the Worker settings', async ({ page }) => {
  await setup(page);
  const got = await page.evaluate(async () => {
    // @ts-ignore
    await _loadMetaConfig();
    // @ts-ignore
    return { app: CONFIG.META_APP_ID, cfg: CONFIG.META_WHATSAPP_CONFIG_ID, v: _metaApiVersion };
  });
  expect(got).toEqual({ app: '111', cfg: '222', v: 'v26.0' });
});

test('only the login code arrives (no session info from Meta): it still finishes instead of leaving an orphan', async ({ page }) => {
  const posted = await setup(page);
  await page.evaluate(() => {
    // @ts-ignore
    _waSignupData = { code: 'c0de', msgElId: 'wsWaMsg', context: 'welcome' };
    // @ts-ignore
    _maybeFinishWaSignup();
  });
  expect(posted.length).toBe(0);
  await expect.poll(() => posted.length, { timeout: 8000 }).toBe(1);
  expect(posted[0]).toEqual({ code: 'c0de', waba_id: '', phone_number_id: '' });
});

test('FINISH_ONLY_WABA (business account without a number id) is no longer ignored', async ({ page }) => {
  const posted = await setup(page);
  await page.evaluate(() => {
    // @ts-ignore
    _waSignupData = { code: 'c0de', msgElId: 'wsWaMsg', context: 'welcome' };
    window.dispatchEvent(new MessageEvent('message', { origin: 'https://www.facebook.com', data: JSON.stringify({ type: 'WA_EMBEDDED_SIGNUP', event: 'FINISH_ONLY_WABA', data: { waba_id: 'W9' } }) }));
  });
  await expect.poll(() => posted.length).toBe(1);
  expect(posted[0]).toEqual({ code: 'c0de', waba_id: 'W9', phone_number_id: '' });
});

test('Channels lists every connected WhatsApp number and offers to add another within the plan limit', async ({ page }) => {
  await setup(page);
  await page.evaluate(() => {
    // @ts-ignore
    Object.assign(clientRecord, { chatwoot_account_id: '93', chatwoot_token: 't', chatwoot_base: 'https://cw', chatwoot_inbox_id: '1', wa_phone_id: 'P1' });
    // @ts-ignore
    _channelsStatus = { ok: true, has_whatsapp: true, whatsapp_limit: { plan: 'Standard', max: 3, used: 2 }, inboxes: [
      { id: 1, name: 'WhatsApp - KSA', channel_type: 'Channel::Whatsapp', phone_number: '+966500000001', meta_credentials: { configured: true } },
      { id: 2, name: 'WhatsApp - UAE', channel_type: 'Channel::Whatsapp', phone_number: '+971500000002', meta_credentials: { configured: false } },
    ] };
    // @ts-ignore
    renderWaNumbersList(_channelsStatus);
  });
  const rows = page.locator('#chWaNumbersList > div');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText('Primary');
  await expect(rows.nth(1)).toContainText('Meta credentials not detected');
  await expect(page.locator('#chWaAddMoreBtn')).toBeEnabled();
  await expect(page.locator('#chWaLimitNote')).toContainText('2 of 3 WhatsApp numbers');
});

test('"Add another WhatsApp number" is disabled with an upgrade note when the plan is full', async ({ page }) => {
  await setup(page);
  await page.evaluate(() => {
    // @ts-ignore
    renderWaNumbersList({ inboxes: [{ id: 1, name: 'WhatsApp', channel_type: 'Channel::Whatsapp', phone_number: '+966500000001', meta_credentials: { configured: true } }], whatsapp_limit: { plan: 'Basic', max: 1, used: 1 } });
  });
  await expect(page.locator('#chWaAddMoreBtn')).toBeDisabled();
  await expect(page.locator('#chWaLimitNote')).toContainText('Upgrade your plan');
});
