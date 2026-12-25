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

async function open(page, { send, alert = null, recheck = null, messages = MESSAGES, extra = null } = {}) {
  const calls = { send: [], health: 0, recheck: 0 };
  const state = { alert };
  await page.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.protocol === 'file:') return route.continue();
    if (url.pathname.endsWith('/session/me')) return route.fulfill({ json: { email: 'owner@x.test', client: { authentik_email: 'owner@x.test' } } });
    if (/\/nocodb\/api\/v2\/tables\/[^/]+\/records$/.test(url.pathname)) return route.fulfill({ json: { list: [LEAD] } });
    if (url.pathname.endsWith('/chat/messages')) return route.fulfill({ json: { messages } });
    if (url.pathname.endsWith('/chat/wa-health/recheck')) { calls.recheck++; state.alert = recheck ? recheck(state.alert) : state.alert; return route.fulfill({ json: { ok: true, alert: state.alert } }); }
    if (url.pathname.endsWith('/chat/wa-health')) { calls.health++; return route.fulfill({ json: { ok: true, alert: state.alert } }); }
    if (url.pathname.endsWith('/chat/send')) { calls.send.push(req.postDataJSON()); return send(route, calls.send.length); }
    if (extra) { const done = await extra(route, url, calls); if (done) return; }
    return route.abort();
  });
  await page.goto(chatsUrl, { waitUntil: 'domcontentloaded' });
  await page.locator('#list .contact', { hasText: 'Asha' }).click();
  await expect(page.locator('#thread .bubble-row')).toHaveCount(messages.length);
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
    messages: [{ role: 'assistant', content: 'Hi from us', ts: minsAgo(30) }], // the customer has not written, so the refusal is true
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

// A reply WhatsApp accepted and then reported as not delivered (the receipt's ⚠): the server sends
// the reason with the message; the bubble says it, and Retry sends the text again as a new message.
const RECEIPT_FAILED = [
  { role: 'user', content: 'Need visa', ts: minsAgo(30) },
  { role: 'assistant', content: 'Your visa form is ready', ts: minsAgo(20), sender_type: 'agent', status: 'failed', error: 'Message undeliverable (#131026)',
    error_detail: { kind: 'customer', title: "Number can't receive this message", fix: 'The number is not on WhatsApp, or is on an old WhatsApp version.', action: 'check_number', raw: 'Message undeliverable · (code 131026)' } },
];
test('a reply reported as not delivered shows why, and Retry sends it again once', async ({ page }) => {
  await page.addInitScript(() => localStorage.removeItem('lv_chat_resent'));
  const { calls } = await open(page, { messages: RECEIPT_FAILED, send: route => route.fulfill({ json: { ok: true, data: {} } }) });
  const failed = page.locator('#thread .bubble.out', { hasText: 'Your visa form is ready' }).first();
  const why = failed.locator('.fail-why');
  await expect(why).toContainText("Number can't receive this message");
  await expect(why.locator('.fail-fix')).toContainText('not on WhatsApp');
  await why.locator('.fail-det summary').click();
  await expect(why.locator('.fail-det code')).toContainText('code 131026');
  await why.locator('.fail-acts button', { hasText: 'Retry' }).click();
  await expect(page.locator('#thread .bubble.out', { hasText: 'Your visa form is ready' })).toHaveCount(2);
  expect(calls.send).toHaveLength(1);
  expect(calls.send[0].text).toBe('Your visa form is ready');
  await expect(why).toContainText('Sent again below');
  await expect(why.locator('.fail-acts button', { hasText: 'Retry' })).toHaveCount(0);
});

test('a ⚠ with no reason from WhatsApp still explains and offers Retry', async ({ page }) => {
  const msgs = [RECEIPT_FAILED[0], { ...RECEIPT_FAILED[1], error: '', error_detail: undefined }];
  await open(page, { messages: msgs, send: route => route.fulfill({ json: { ok: true, data: {} } }) });
  const why = page.locator('#thread .fail-why');
  await expect(why).toContainText('WhatsApp did not say why');
  await expect(why.locator('.fail-acts button', { hasText: 'Retry' })).toBeVisible();
});

test('Retry on an undelivered voice note uploads the same recording again', async ({ page }) => {
  await page.addInitScript(() => localStorage.removeItem('lv_chat_resent'));
  const voice = { role: 'assistant', content: '', ts: minsAgo(20), sender_type: 'agent', status: 'failed', error: 'Media upload error (#131053)',
    attachment: { kind: 'voice', url: 'https://media.example.test/v/abc.ogg', name: 'Voice message', duration: 4 },
    error_detail: { kind: 'media', title: 'File could not be uploaded', fix: 'voice notes must be OGG/Opus, MP3, AAC or M4A', action: '', raw: 'Media upload error · (code 131053)' } };
  const { calls } = await open(page, {
    messages: [RECEIPT_FAILED[0], voice],
    send: route => route.fulfill({ json: { ok: true } }),
    extra: async (route, url, calls) => {
      if (url.hostname === 'media.example.test') { await route.fulfill({ body: Buffer.from('OggS-fake'), headers: { 'Content-Type': 'audio/ogg', 'Access-Control-Allow-Origin': '*' } }); return true; }
      if (url.pathname.endsWith('/quote/send')) { calls.upload = (calls.upload || 0) + 1; calls.uploadBody = route.request().postData() || ''; await route.fulfill({ json: { ok: true, data: {} } }); return true; }
      return false;
    },
  });
  const why = page.locator('#thread .fail-why');
  await expect(why).toContainText('File could not be uploaded');
  await why.locator('.fail-acts button', { hasText: 'Retry' }).click();
  await expect(page.locator('#thread .bubble.out .vp')).toHaveCount(2);
  await expect.poll(() => calls.upload).toBe(1);
  expect(calls.uploadBody).toContain('name="kind"');
  expect(calls.uploadBody).toContain('voice');
  expect(calls.send).toHaveLength(0);
});

// WhatsApp's 24-hour window is per business number: with two numbers, a reply goes from the one the
// customer last wrote to (`reply`), not the lead's first number (`current`).
test('with two numbers, a reply defaults to the number the customer last wrote to', async ({ page }) => {
  const nums = { ok: true, current: '3', reply: '9', numbers: [
    { inbox_id: '3', phone: '+971529319100', current: true, reply: false },
    { inbox_id: '9', phone: '+971500005725', current: false, reply: true }] };
  const { calls } = await open(page, {
    send: route => route.fulfill({ json: { ok: true, data: {} } }),
    extra: async (route, url) => { if (url.pathname.endsWith('/chat/numbers')) { await route.fulfill({ json: nums }); return true; } return false; },
  });
  const pick = page.locator('#fromNum select');
  await expect(pick).toHaveValue('9');
  await expect(pick.locator('option[value="9"]')).toContainText('customer wrote here last');
  await sendText(page, 'hi');
  await expect.poll(() => calls.send.length).toBe(1);
  expect(calls.send[0].inbox_id).toBe('9');
});
