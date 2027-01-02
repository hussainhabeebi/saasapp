// Settings → Persona & Tone → 🕔 Office hours & WhatsApp agent (cloudflare-worker/bot-persona.js
// bpOfficeConfig / bpAgentConfig). Off by default; saving keeps every other bot setting.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dashboardUrl = 'file://' + path.resolve(__dirname, '../dashboard.html');

async function setup(page, botConfig) {
  await page.route('**/*', route => new URL(route.request().url()).protocol === 'file:' ? route.continue() : route.fulfill({ json: { list: [] } }));
  await page.goto(dashboardUrl, { waitUntil: 'domcontentloaded' });
  await page.evaluate(bc => {
    // @ts-ignore
    clientId = '7'; myEmail = 'boss@x.com'; sessionToken = 'tok';
    // @ts-ignore
    clientRecord = { client_name: 'Couplo', industry: 'ecommerce', bot_config: JSON.stringify(bc), authentik_email: 'boss@x.com' };
    // @ts-ignore
    window.__saved = []; patchClient = async (f) => { window.__saved.push(f); clientRecord = { ...clientRecord, ...f }; };
  }, botConfig);
}
const setVal = (page, id, v) => page.evaluate(([id, v]) => { document.getElementById(id).value = v; }, [id, v]);
const lastSaved = async (page) => JSON.parse((await page.evaluate(() => window.__saved)).at(-1).bot_config);

test('the card is off by default with 9 AM – 5 PM office hours', async ({ page }) => {
  await setup(page, {});
  const card = page.locator('#bpOfficeCard');
  await expect(card).toContainText('Office hours');
  await expect(card).toContainText('all day Sunday');
  await expect(card.locator('#cfg_bp_office_hours')).toHaveValue('No');
  await expect(card.locator('#cfgBpOfficeStart')).toHaveValue('9');
  await expect(card.locator('#cfgBpOfficeEnd')).toHaveValue('17');
  await expect(card.locator('#cfg_bp_wa_agent')).toHaveValue('No');
});

test('turning both on saves the keys and keeps the other settings', async ({ page }) => {
  await setup(page, { bp_empathy: true, rq_dedupe: true, timezone: 'Asia/Dubai' });
  // @ts-ignore
  await page.evaluate(() => populateBotBehaviorPage());
  await setVal(page, 'cfg_bp_office_hours', 'Yes');
  await setVal(page, 'cfgBpOfficeEnd', '18');
  await setVal(page, 'cfg_bp_wa_agent', 'Yes');
  await setVal(page, 'cfgBpAgentName', '  Riya ');
  await page.evaluate(() => document.getElementById('saveBotOfficeAgent').click());
  // @ts-ignore
  await expect.poll(() => page.evaluate(() => window.__saved.length)).toBe(1);
  expect(await lastSaved(page)).toEqual({ bp_empathy: true, rq_dedupe: true, timezone: 'Asia/Dubai',
    bp_office_hours: true, bp_office_start: 9, bp_office_end: 18, bp_wa_agent: true, bp_agent_name: 'Riya' });
});

test('saved values load; turning office hours off removes its keys; a bad range is refused', async ({ page }) => {
  await setup(page, { bp_office_hours: true, bp_office_start: 10, bp_office_end: 19, bp_wa_agent: true, bp_agent_name: 'Riya' });
  // @ts-ignore
  await page.evaluate(() => populateBotBehaviorPage());
  await expect(page.locator('#cfg_bp_office_hours')).toHaveValue('Yes');
  await expect(page.locator('#cfgBpOfficeStart')).toHaveValue('10');
  await expect(page.locator('#cfgBpOfficeEnd')).toHaveValue('19');
  await expect(page.locator('#cfgBpAgentName')).toHaveValue('Riya');
  await setVal(page, 'cfgBpOfficeStart', '20');
  await page.evaluate(() => document.getElementById('saveBotOfficeAgent').click());
  await expect(page.locator('#saveBotOfficeAgentMsg')).toContainText('must be after');
  // @ts-ignore
  expect(await page.evaluate(() => window.__saved.length)).toBe(0);
  await setVal(page, 'cfg_bp_office_hours', 'No');
  await page.evaluate(() => document.getElementById('saveBotOfficeAgent').click());
  // @ts-ignore
  await expect.poll(() => page.evaluate(() => window.__saved.length)).toBe(1);
  expect(await lastSaved(page)).toEqual({ bp_wa_agent: true, bp_agent_name: 'Riya' });
});
