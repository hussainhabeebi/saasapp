// Settings → Bot Auto-Reply: a new-signup account (chatwoot_sso_mode 'auto') can't switch the bot
// on until it has a prompt; existing accounts save as before.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dashboardUrl = 'file://' + path.resolve(__dirname, '../dashboard.html');

async function setup(page, rec) {
  await page.route('**/*', route => new URL(route.request().url()).protocol === 'file:' ? route.continue() : route.fulfill({ json: { list: [] } }));
  await page.goto(dashboardUrl, { waitUntil: 'domcontentloaded' });
  await page.evaluate(r => {
    // @ts-ignore
    clientId = '7'; myEmail = 'boss@x.com'; sessionToken = 'tok';
    // @ts-ignore
    clientRecord = { client_name: 'Acme', authentik_email: 'boss@x.com', ...r };
    // @ts-ignore
    window.__saved = []; patchClient = async (f) => { window.__saved.push(f); clientRecord = { ...clientRecord, ...f }; };
    document.getElementById('cfgBotReplyDisabled').value = 'No';
    document.getElementById('saveBotReplyDisabled').click();
  }, rec);
}

test('new signup without a prompt: switching the bot on is refused with a hint', async ({ page }) => {
  await setup(page, { chatwoot_sso_mode: 'auto', main_prompt: '' });
  await expect(page.locator('#saveBotReplyDisabledMsg')).toContainText('Add your bot prompt first');
  // @ts-ignore
  expect(await page.evaluate(() => window.__saved.length)).toBe(0);
});

test('new signup with a prompt: the bot can be switched on', async ({ page }) => {
  await setup(page, { chatwoot_sso_mode: 'auto', main_prompt: 'You are the assistant for Acme.' });
  // @ts-ignore
  await expect.poll(() => page.evaluate(() => window.__saved)).toEqual([{ bot_reply_disabled: 'No' }]);
});

test('existing account: saves as before, prompt or not', async ({ page }) => {
  await setup(page, { main_prompt: '' });
  // @ts-ignore
  await expect.poll(() => page.evaluate(() => window.__saved)).toEqual([{ bot_reply_disabled: 'No' }]);
});
