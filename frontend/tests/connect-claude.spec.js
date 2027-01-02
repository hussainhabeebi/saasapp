// Connect Claude: the consent page (connect-claude.html), coming back to it after signing in, and
// the card in Settings → Integrations. The Worker is stubbed.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const file = (f) => 'file://' + path.resolve(dir, '..', f);
const H = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' };
const info = { app_name: 'Claude', return_host: 'claude.ai', can_write: true, account: 'Acme <b>Travel</b>', email: 'anu@acme.test' };

async function stub(page, answers = {}) {
  const calls = [];
  await page.route(/^https?:/, async (route) => {
    const r = route.request(), url = new URL(r.url());
    if (url.hostname === 'claude.ai') return route.fulfill({ body: 'back in claude', contentType: 'text/html' });
    if (r.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: H });
    const a = { '/session/me': [200, {}], '/oauth/request': [200, info], ...answers }[url.pathname];
    if (!a) return route.abort();
    calls.push([url.pathname, r.method() === 'POST' ? r.postDataJSON() : url.search, r.headers().authorization]);
    return route.fulfill({ status: a[0], json: a[1], headers: H });
  });
  return calls;
}
const signedIn = (page) => page.addInitScript(() => localStorage.setItem('lv_session', 'tok'));

test('shows who and what, view only by default, and returns to Claude', async ({ page }) => {
  await signedIn(page);
  const calls = await stub(page, { '/oauth/decision': [200, { redirect: 'https://claude.ai/api/mcp/auth_callback?code=c' }] });
  await page.goto(file('connect-claude.html') + '?req=abc123');
  await expect(page.getByRole('heading')).toHaveText('Claude wants to use your Leadvyne account');
  await expect(page.locator('#account')).toHaveText('Acme <b>Travel</b>');
  await expect(page.locator('#host')).toHaveText('claude.ai');
  await expect(page.getByRole('radio', { name: /View only/ })).toBeChecked();
  await page.getByRole('radio', { name: /make changes/ }).check();
  await page.getByRole('button', { name: 'Allow' }).click();
  await page.waitForURL(/claude\.ai/);
  expect(calls.find((c) => c[0] === '/oauth/decision')).toEqual(['/oauth/decision', { id: 'abc123', allow: true, access: 'write' }, 'Bearer tok']);
});

test('cancel says no; an old request explains itself', async ({ page }) => {
  await signedIn(page);
  const calls = await stub(page, { '/oauth/decision': [200, { redirect: 'https://claude.ai/api/mcp/auth_callback?error=access_denied' }] });
  await page.goto(file('connect-claude.html') + '?req=abc123');
  await page.getByRole('button', { name: 'Cancel' }).click();
  await page.waitForURL(/claude\.ai/);
  expect(calls.at(-1)[1].allow).toBe(false);
  await stub(page, { '/oauth/request': [404, { error: 'This request has run out.' }] });
  await page.goto(file('connect-claude.html') + '?req=old');
  await expect(page.locator('#note')).toHaveText('This request has run out.');
  await expect(page.locator('#ask')).toBeHidden();
});

test('not signed in: sign in on the dashboard, then back to the same request', async ({ page }) => {
  await stub(page, { '/session/password': [200, { session_token: 'tok', client_id: '7', email: 'boss@x.com', client: { Id: 7, client_name: 'Acme', industry: 'general' } }] });
  await page.goto(file('connect-claude.html') + '?req=abc123');
  await page.waitForURL(/dashboard\.html/);
  await expect(page.locator('#gBtn')).toBeEnabled();
  await page.getByLabel('Email or username').fill('boss@x.com');
  await page.getByLabel('Password', { exact: true }).fill('good-pass');
  await page.click('#gBtn');
  await page.waitForURL(/connect-claude\.html\?req=abc123/);
  await expect(page.getByRole('button', { name: 'Allow' })).toBeVisible();
});

test('Integrations: address, connections, disconnect', async ({ page }) => {
  let list = [{ id: 'g1', email: 'anu@acme.test', app_name: 'Claude <i>', access: 'write', created_at: Date.now(), last_used_at: Date.now() }];
  const calls = await stub(page);
  await page.route('**/mcp/connections**', async (route) => {
    const r = route.request();
    if (r.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: H });
    if (r.method() === 'POST') { calls.push(r.postDataJSON()); list = []; return route.fulfill({ json: { ok: true }, headers: H }); }
    return route.fulfill({ json: { connections: list }, headers: H });
  });
  await page.goto(file('dashboard.html'), { waitUntil: 'domcontentloaded' });
  await page.evaluate(() => { document.getElementById('gate').classList.add('hidden'); document.getElementById('app').classList.add('show'); document.getElementById('pageIntegrations').classList.remove('hidden'); return claudeConnectionsLoad(); });
  await expect(page.locator('#claudeUrl')).toHaveValue(/^https:\/\/.+\/mcp$/);
  await expect(page.locator('#claudeConnections')).toContainText('Claude <i> · anu@acme.test');
  await page.locator('#claudeConnections button').evaluate((b) => b.click());
  await expect(page.locator('#claudeConnections')).toContainText('Nobody has connected Claude yet');
  expect(calls.at(-1)).toEqual({ id: 'g1' });
});
