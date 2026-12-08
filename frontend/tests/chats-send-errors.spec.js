// Chats (chats.html): a failed WhatsApp send says exactly what went wrong — plain title, the fix and
// the full original error under Details (never cut short) — the account-wide WhatsApp connection
// banner with Re-check, automatic resend once the connection is back, and the note shown when a
// reply went out through the backup route (Chatwoot). Hermetic file:// setup like the other specs.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const chatsUrl = 'file://' + path.resolve(__dirname, '../chats.html') + '?client=48&token=t';
const sandboxChromium = '/opt/pw-browsers/chromium';
test.use({ launchOptions: existsSync(sandboxChromium) ? { executablePath: sandboxChromium } : {} });

const minsAgo = m => new Date(Date.now() - m * 60000).toISOString();
const MESSAGES = [{ role: 'user', content: 'Hi', ts: minsAgo(30) }];
const LEAD = { Id: 7, ClientId: '48', Name: 'Asha', Phone: '919800000000', ConversationID: '55', LastMsgAt: minsAgo(30), ConvHistory: JSON.stringify(MESSAGES) };
const RAW = "Unsupported post request. Object with ID '231745710012661' does not exist, cannot be loaded due to missing permissions, or does not support this operation. · (code 100/33) · fbtrace_id AbC123";
const DETAIL = { kind: 'connection', title: 'WhatsApp number disconnected from Leadvyne', fix: 'Open Settings → Channels and press “Re-detect credentials”.', action: 'reconnect', fallback: true, code: 100, subcode: 33, raw: RAW };
const ALERT = { title: DETAIL.title, fix: DETAIL.fix, action: 'reconnect', raw: RAW, code: 100, subcode: 33, since: Date.now() - 120000, count: 2 };

async function open(page, { send, alert = null, recheck = null } = {}) {
  const calls = { send: [], health: 0, recheck: 0 };
  const state = { alert };
  await page.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.protocol === 'file:') return route.continue();
    if (url.pathname.endsWith('/session/me')) return route.fulfill({ json: { email: 'owner@x.test', client: { authentik_email: 'owner@x.test' } } });
    if (/\/nocodb\/api\/v2\/tables\/[^/]+\/records$/.test(url.pathname)) return route.fulfill({ json: { list: [LEAD] } });
    if (url.pathname.endsWith('/chat/messages')) return route.fulfill({ json: { messages: MESSAGES } });
    if (url.pathname.endsWith('/chat/wa-health/recheck')) { calls.recheck++; state.alert = recheck ? recheck(state.alert) : state.alert; return route.fulfill({ json: { ok: true, alert: state.alert } }); }
    if (url.pathname.endsWith('/chat/wa-health')) { calls.health++; return route.fulfill({ json: { ok: true, alert: state.alert } }); }
    if (url.pathname.endsWith('/chat/send')) { calls.send.push(req.postDataJSON()); return send(route, calls.send.length); }
    return route.abort();
  });
  await page.goto(chatsUrl, { waitUntil: 'domcontentloaded' });
  await page.locator('#list .contact', { hasText: 'Asha' }).click();
  await expect(page.locator('#thread .bubble-row')).toHaveCount(1);
  return { calls, state };
}
const sendText = async (page, text) => { await page.locator('#msg').fill(text); await page.locator('#msg').press('Enter'); };

test('a failed send shows the plain reason, the fix and the full error under Details', async ({ page }) => {
  await open(page, { send: route => route.fulfill({ status: 502, json: { error: 'WhatsApp: Unsupported post request… (#100/33)', detail: DETAIL } }) });
  await sendText(page, 'Hello');
  const why = page.locator('#thread .fail-why');
  await expect(why).toContainText('WhatsApp number disconnected from Leadvyne');
  await expect(why.locator('.fail-fix')).toContainText('Re-detect credentials');
  const code = why.locator('.fail-det code');
  await expect(code).toBeHidden();
  await why.locator('.fail-det summary').click();
  await expect(code).toContainText('does not support this operation.');
  await expect(code).toContainText('fbtrace_id AbC123');
});

test('an old-style error with no explanation still shows in full under Details', async ({ page }) => {
  const long = 'Something very specific went wrong '.repeat(6).trim();
  await open(page, { send: route => route.fulfill({ status: 502, json: { error: long } }) });
  await sendText(page, 'Hello');
  const why = page.locator('#thread .fail-why');
  await why.locator('.fail-det summary').click();
  await expect(why.locator('.fail-det code')).toHaveText(long);
});

test('the connection banner shows on open; Re-check clears it and resends what failed because of it', async ({ page }) => {
  let sendOk = false;
  const { calls } = await open(page, {
    alert: ALERT,
    recheck: () => { sendOk = true; return null; },
    send: route => sendOk ? route.fulfill({ json: { ok: true, data: { via: 'chatwoot' } } }) : route.fulfill({ status: 502, json: { error: 'x', detail: DETAIL } }),
  });
  const banner = page.locator('#waAlert .wa-alert');
  await expect(banner).toContainText('WhatsApp number disconnected from Leadvyne');
  await sendText(page, 'Are you there?');
  await expect(page.locator('#thread .tick-failed')).toBeVisible();
  await banner.getByRole('button', { name: /Re-check now/ }).click();
  await expect(page.locator('#waAlert')).toBeHidden();
  await expect(page.locator('#thread .bubble.out', { hasText: 'Are you there?' }).locator('.tick')).toBeVisible();
  expect(calls.send).toHaveLength(2);
  expect(calls.recheck).toBe(1);
});

test('a customer-side refusal (24-hour window) is not resent when the banner clears', async ({ page }) => {
  let alert = ALERT;
  const { calls } = await open(page, {
    alert,
    recheck: () => null,
    send: route => route.fulfill({ status: 422, json: { error: 'x', detail: { kind: 'customer', title: '24-hour window closed', fix: 'Send an approved template instead.', action: 'template', raw: 'Re-engagement message · (code 131047)' } } }),
  });
  await sendText(page, 'Late reply');
  await expect(page.locator('#thread .fail-why')).toContainText('24-hour window closed');
  await expect(page.locator('#thread .fail-acts button', { hasText: 'Send template' })).toBeVisible();
  await page.locator('#waAlert .wa-alert').getByRole('button', { name: /Re-check now/ }).click();
  await expect(page.locator('#waAlert')).toBeHidden();
  await page.waitForTimeout(300);
  expect(calls.send).toHaveLength(1);
});

test('a reply that went out through Chatwoot says so', async ({ page }) => {
  await open(page, { send: route => route.fulfill({ json: { ok: true, data: { via: 'chatwoot_fallback', fallback_reason: DETAIL } } }) });
  await sendText(page, 'Backup route');
  const row = page.locator('#thread .bubble.out', { hasText: 'Backup route' });
  await expect(row.locator('.tick')).toBeVisible();
  await expect(row.locator('.via-note')).toContainText('Sent via Chatwoot (backup route)');
});
