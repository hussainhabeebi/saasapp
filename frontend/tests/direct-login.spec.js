// Sign in and "Forgot password" on the dashboard's own gate (gateSignIn / gateSendCode / gateReset).
// The Worker is stubbed; when it answers {hosted:true} the browser must carry on at Authentik.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dashboardUrl = 'file://' + path.resolve(__dirname, '../dashboard.html');
const session = { session_token: 'tok', client_id: '7', email: 'boss@x.com', client: { Id: 7, client_name: 'Acme', industry: 'general' } };

async function open(page, answers, query = '') {
  const calls = [], authentik = [];
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.protocol === 'file:') return route.continue();
    if (url.hostname === 'secure.leadvyne.com') {
      if (route.request().frame() === page.mainFrame()) authentik.push(url);
      return route.fulfill({ body: 'authentik', contentType: 'text/html' });
    }
    const a = answers[url.pathname];
    if (a && route.request().method() === 'POST') {
      calls.push([url.pathname, route.request().postDataJSON()]);
      const [status, json] = typeof a === 'function' ? a(route.request().postDataJSON()) : a;
      return route.fulfill({ status, json, headers: { 'Access-Control-Allow-Origin': '*' } });
    }
    if (a && route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' } });
    return route.abort();
  });
  await page.goto(dashboardUrl + query, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#gBtn')).toBeEnabled();
  return { calls, authentik };
}

test('email and password open the dashboard without leaving the page', async ({ page }) => {
  const { calls, authentik } = await open(page, { '/session/password': (b) => b.password === 'good-pass' ? [200, session] : [401, { error: 'Not right.' }] });
  await page.getByLabel('Email or username').fill('boss@x.com');
  await page.getByLabel('Password', { exact: true }).fill('bad');
  await page.keyboard.press('Enter');
  await expect(page.locator('#gErr')).toHaveText('Not right.');
  await expect(page.locator('#gBtn')).toHaveText('Sign in');
  await page.getByLabel('Password', { exact: true }).fill('good-pass');
  await page.click('#gBtn');
  await expect(page.locator('#gate')).toBeHidden();
  expect(calls.at(-1)).toEqual(['/session/password', { login: 'boss@x.com', password: 'good-pass' }]);
  expect(await page.evaluate(() => localStorage.getItem('lv_session'))).toBe('tok');
  expect(await page.evaluate(() => JSON.stringify(localStorage).includes('good-pass'))).toBe(false);
  expect(authentik).toEqual([]);

  // Sign out comes back to this form, not Authentik's page, and remembers who it was.
  await Promise.all([page.waitForEvent('domcontentloaded'), page.evaluate(() => { signOut(); })]);
  await expect(page.locator('#gFormLogin')).toBeVisible();
  await expect(page.locator('#gLogin')).toHaveValue('boss@x.com');
  await expect(page.locator('#gPass')).toHaveValue('');
  expect(await page.evaluate(() => localStorage.getItem('lv_session'))).toBeNull();
  expect(authentik).toEqual([]);
});

test('forgot password: code and new password, then straight in', async ({ page }) => {
  const { calls } = await open(page, { '/password/forgot': [200, { ok: true }], '/password/reset': (b) => b.code === '123456' ? [200, session] : [400, { error: 'Wrong code.' }] });
  await page.fill('#gLogin', 'boss@x.com');
  await page.click('#gForgot');
  await expect(page.locator('#gForgotEmail')).toHaveValue('boss@x.com');
  await page.click('#gSendBtn');
  await expect(page.locator('#gResetTo')).toHaveText('boss@x.com');
  await expect(page.locator('#gResend')).toBeDisabled();
  await page.fill('#gCode', '000000'); await page.fill('#gNewPass', 'short');
  await page.click('#gResetBtn');
  await expect(page.locator('#gResetErr')).toContainText('8 characters');
  await page.fill('#gNewPass', 'brand-new-1'); await page.click('#gResetBtn');
  await expect(page.locator('#gResetErr')).toHaveText('Wrong code.');
  await page.fill('#gCode', '123 456'); await page.click('#gResetBtn');
  await expect(page.locator('#gate')).toBeHidden();
  expect(calls.at(-1)).toEqual(['/password/reset', { email: 'boss@x.com', code: '123456', password: 'brand-new-1' }]);
});

for (const [why, answer] of [['2FA', [200, { hosted: true }]], ['a Worker without this route', [404, { error: 'Not found' }]]]) {
  test(`${why}: carries on at Authentik by itself`, async ({ page }) => {
    const { authentik } = await open(page, { '/session/password': answer });
    await page.fill('#gLogin', 'boss@x.com'); await page.fill('#gPass', 'good-pass');
    await Promise.all([page.waitForURL(/secure\.leadvyne\.com/), page.click('#gBtn')]);
    expect(authentik.some((u) => u.pathname === '/application/o/authorize/')).toBe(true);
  });
}

test('forgot password for an email without a login says so instead of waiting for a code', async ({ page }) => {
  await open(page, { '/password/forgot': [400, { error: 'No account uses this email.', code: 'NO_ACCOUNT' }] });
  await page.click('#gForgot'); await page.fill('#gForgotEmail', 'who@x.com'); await page.click('#gSendBtn');
  await expect(page.locator('#gForgotErr')).toHaveText('No account uses this email.');
  await expect(page.locator('#gFormReset')).toBeHidden();
});

test('no connection: says so and stays on the form', async ({ page }) => {
  await open(page, {});
  await page.fill('#gLogin', 'boss@x.com'); await page.fill('#gPass', 'good-pass'); await page.click('#gBtn');
  await expect(page.locator('#gErr')).toContainText("Can't connect");
  await expect(page.locator('#gPass')).toHaveValue('good-pass');
});

test('create account: code, password, then the welcome setup, all on this page', async ({ page }) => {
  const { calls, authentik } = await open(page, { '/signup/start': [200, { ok: true }], '/signup/finish': [200, { ...session, isNewSignup: true }] });
  await page.click('#gNew');
  await page.fill('#gForgotEmail', 'New@Shop.com'); await page.click('#gSendBtn');
  await expect(page.locator('#gFormReset')).toContainText('We sent a code to new@shop.com');
  await page.fill('#gCode', '123456'); await page.fill('#gNewPass', 'brand-new-1');
  await expect(page.locator('#gResetBtn')).toHaveText('Create account');
  await page.click('#gResetBtn');
  await expect(page.locator('#gate')).toBeHidden();
  expect(calls.filter(([p]) => p.startsWith('/signup'))).toEqual([['/signup/start', { email: 'new@shop.com' }], ['/signup/finish', { email: 'new@shop.com', code: '123456', password: 'brand-new-1' }]]);
  expect(authentik).toEqual([]);
});

test('the website email form lands on the code box; "Sign Up Free" lands on the email box', async ({ page }) => {
  const { calls } = await open(page, { '/signup/start': [200, { ok: true }] }, '?autoSignup=1&email=new%40shop.com');
  await expect(page.locator('#gCode')).toBeVisible();
  expect(calls).toEqual([['/signup/start', { email: 'new@shop.com' }]]);
  await page.goto(dashboardUrl + '?signup=1', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#gForgotEmail')).toBeVisible();
  await expect(page.locator('#gFormForgot')).toContainText('Create your account');
});

test('creating an account that exists goes to sign in with the email filled in', async ({ page }) => {
  await open(page, { '/signup/start': [409, { error: 'You already have an account.', code: 'HAS_ACCOUNT' }], '/password/forgot': [200, { ok: true }] });
  await page.click('#gNew'); await page.fill('#gForgotEmail', 'boss@x.com'); await page.click('#gSendBtn');
  await expect(page.locator('#gErr')).toHaveText('You already have an account.');
  await expect(page.locator('#gLogin')).toHaveValue('boss@x.com');
  // From here "Forgot password?" is a reset again, not a sign-up.
  await page.click('#gForgot'); await page.click('#gSendBtn');
  await expect(page.locator('#gResetBtn')).toHaveText('Save and sign in');
});
