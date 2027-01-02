// Chats: a "(sent a photo)" bubble with no picture offers "Load the photo/file", which asks the
// Worker to re-add that customer's missing media from Leadvyne direct and reloads the thread.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const chatsUrl = 'file://' + path.resolve(__dirname, '../chats.html') + '?client=48&token=t';

test('a "(sent a photo)" bubble loads the missing photo into the chat', async ({ page }) => {
  let restored = false; const posted = [];
  const before = [{ role: 'user', content: '(sent a photo)', ts: '2026-09-20T09:00:00.000Z' }, { role: 'user', content: 'hello', ts: '2026-09-20T09:01:00.000Z' }];
  const after = [{ role: 'user', content: '', ts: '2026-09-20T09:00:00.000Z', attachment: { kind: 'image', url: 'https://cw.test/p.jpg' } }, before[1]];
  const lead = { Id: 7, ClientId: '48', Name: 'Asha', Phone: '+91 98000 00000', ConversationID: '55', LastMsgAt: '2026-09-20T09:01:00.000Z', LastCustomerMsgAt: '2026-09-20T09:01:00.000Z', ConvHistory: JSON.stringify(before) };
  await page.route('**/*', async (route) => {
    const req = route.request(), url = new URL(req.url());
    if (url.protocol === 'file:') return route.continue();
    if (url.pathname.endsWith('/session/me')) return route.fulfill({ json: { email: 'owner@x.test', client: { authentik_email: 'owner@x.test' } } });
    if (/\/nocodb\/api\/v2\/tables\/[^/]+\/records$/.test(url.pathname)) return route.fulfill({ json: { list: [lead] } });
    if (url.pathname.endsWith('/chat/messages')) return route.fulfill({ json: { messages: restored ? after : before } });
    if (url.pathname.endsWith('/inbox-pro/direct/restore-lead')) { posted.push(req.postDataJSON()); restored = true; return route.fulfill({ json: { ok: true, phone_found: true, stats: { added: 1 } } }); }
    return route.abort();
  });
  await page.goto(chatsUrl, { waitUntil: 'domcontentloaded' });
  await page.locator('#list .contact').first().click();
  const rows = page.locator('#thread .bubble-row');
  await expect(rows.nth(0).locator('.restore-btn')).toHaveText('↻ Load the photo/file');
  await expect(rows.nth(1).locator('.restore-btn')).toHaveCount(0);
  await rows.nth(0).locator('.restore-btn').click();
  await expect(rows.nth(0).locator('img.media')).toHaveAttribute('src', 'https://cw.test/p.jpg');
  await expect(page.locator('#thread .restore-btn')).toHaveCount(0);
  expect(posted).toEqual([{ phone: '919800000000' }]);
});

test('when Leadvyne direct does not have it, the file is loaded from Chatwoot', async ({ page }) => {
  let restored = false; const posted = [];
  const before = [{ role: 'user', content: '(sent a photo)', ts: '2026-09-20T09:00:00.000Z' }, { role: 'user', content: 'hello', ts: '2026-09-20T09:01:00.000Z' }];
  const after = [{ role: 'user', content: '', ts: '2026-09-20T09:00:00.000Z', attachment: { kind: 'image', url: 'https://cw.test/p.jpg' } }, before[1]];
  const lead = { Id: 7, ClientId: '48', Name: 'Asha', Phone: '+91 98000 00000', ConversationID: '55', LastMsgAt: '2026-09-20T09:01:00.000Z', LastCustomerMsgAt: '2026-09-20T09:01:00.000Z', ConvHistory: JSON.stringify(before) };
  await page.route('**/*', async (route) => {
    const req = route.request(), url = new URL(req.url());
    if (url.protocol === 'file:') return route.continue();
    if (url.pathname.endsWith('/session/me')) return route.fulfill({ json: { email: 'owner@x.test', client: { authentik_email: 'owner@x.test' } } });
    if (/\/nocodb\/api\/v2\/tables\/[^/]+\/records$/.test(url.pathname)) return route.fulfill({ json: { list: [lead] } });
    if (url.pathname.endsWith('/chat/messages')) return route.fulfill({ json: { messages: restored ? after : before } });
    if (url.pathname.endsWith('/inbox-pro/direct/restore-lead')) { posted.push(req.postDataJSON()); return route.fulfill({ json: { ok: true, phone_found: true, stats: { added: 0 } } }); }
    if (url.pathname.endsWith('/chats/history-import')) { posted.push(req.postDataJSON()); restored = true; return route.fulfill({ json: { ok: true, added: 1 } }); }
    return route.abort();
  });
  await page.goto(chatsUrl, { waitUntil: 'domcontentloaded' });
  await page.locator('#list .contact').first().click();
  const rows = page.locator('#thread .bubble-row');
  await expect(rows.nth(0).locator('.restore-btn')).toHaveText('↻ Load the photo/file');
  await expect(rows.nth(1).locator('.restore-btn')).toHaveCount(0);
  await rows.nth(0).locator('.restore-btn').click();
  await expect(rows.nth(0).locator('img.media')).toHaveAttribute('src', 'https://cw.test/p.jpg');
  await expect(page.locator('#thread .restore-btn')).toHaveCount(0);
  expect(posted).toEqual([{ phone: '919800000000' }, { lead_id: 7 }]);
});
