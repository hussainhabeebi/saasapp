// Settings → Persona & Tone → 🧑 Human-like chat: fifteen bot_config switches (cloudflare-worker/bot-persona.js).
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dashboardUrl = 'file://' + path.resolve(__dirname, '../dashboard.html');
const KEYS = ['bp_split_messages', 'bp_ban_phrases', 'bp_calm_punctuation', 'bp_mirror_customer', 'bp_answer_first', 'bp_one_question',
  'bp_read_typing', 'bp_human_hours', 'bp_refer_back', 'bp_empathy', 'bp_back_off', 'bp_media_guard', 'bp_previous_answers', 'bp_strict_relevance', 'bp_silent_unknown'];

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

test('the card lists all fifteen switches, off by default', async ({ page }) => {
  await setup(page, {});
  const card = page.locator('#bpCard');
  await expect(card).toContainText('🧑 Human-like chat');
  for (const key of KEYS) await expect(card.locator('#cfg_' + key)).toHaveValue('No');
  await expect(card).toContainText('Sunday');
  // @ts-ignore — the dashboard script with the new handlers parsed and ran
  expect(await page.evaluate(() => typeof bpApplyAll === 'function' && Array.isArray(BP_TOGGLE_KEYS) && BP_TOGGLE_KEYS.length)).toBe(15);
});

test('saved switches load, and Save keeps other bot settings', async ({ page }) => {
  await setup(page, { bp_empathy: true, bp_human_hours: true, rq_dedupe: true, timezone: 'Asia/Kolkata' });
  // @ts-ignore
  await page.evaluate(() => populateBotBehaviorPage());
  await expect(page.locator('#cfg_bp_empathy')).toHaveValue('Yes');
  await expect(page.locator('#cfg_bp_human_hours')).toHaveValue('Yes');
  await expect(page.locator('#cfg_bp_one_question')).toHaveValue('No');
  await page.evaluate(() => {
    document.getElementById('cfg_bp_empathy').value = 'No';
    document.getElementById('cfg_bp_one_question').value = 'Yes';
    document.getElementById('saveBotPersona').click();
  });
  // @ts-ignore
  await expect.poll(() => page.evaluate(() => window.__saved.length)).toBe(1);
  // @ts-ignore
  const saved = JSON.parse((await page.evaluate(() => window.__saved))[0].bot_config);
  expect(saved).toEqual({ bp_human_hours: true, bp_one_question: true, rq_dedupe: true, timezone: 'Asia/Kolkata' });
});

test('"Turn all on" selects every switch', async ({ page }) => {
  await setup(page, {});
  // @ts-ignore
  await page.evaluate(() => bpApplyAll());
  for (const key of KEYS.filter(k => k !== 'bp_strict_relevance' && k !== 'bp_silent_unknown')) await expect(page.locator('#cfg_' + key)).toHaveValue('Yes');
  await expect(page.locator('#cfg_bp_silent_unknown')).toHaveValue('No');
  // 🎯 Reply only when needed hands photos to the team — never switched on by "Turn all on".
  await expect(page.locator('#cfg_bp_strict_relevance')).toHaveValue('No');
  await expect(page.locator('#saveBotPersonaMsg')).toContainText('press Save');
});

test('🎯 Reply only when needed saves its photo reply and wait options', async ({ page }) => {
  await setup(page, { bp_strict_relevance: true, bp_strict_wait_s: 30, bp_strict_media_reply: 'silent', rq_dedupe: true });
  // @ts-ignore
  await page.evaluate(() => populateBotBehaviorPage());
  await expect(page.locator('#bpStrictBlock')).toContainText('Reply only when needed');
  await expect(page.locator('#cfg_bp_strict_relevance')).toHaveValue('Yes');
  await expect(page.locator('#cfgBpStrictWait')).toHaveValue('30');
  await expect(page.locator('#cfgBpStrictMediaReply')).toHaveValue('silent');
  await page.evaluate(() => {
    document.getElementById('cfgBpStrictWait').value = '20';
    document.getElementById('cfgBpStrictMediaReply').value = 'ack';
    document.getElementById('saveBotPersona').click();
  });
  // @ts-ignore
  await expect.poll(() => page.evaluate(() => window.__saved.length)).toBe(1);
  // @ts-ignore
  let saved = JSON.parse((await page.evaluate(() => window.__saved))[0].bot_config);
  expect(saved).toEqual({ bp_strict_relevance: true, rq_dedupe: true });
  await page.evaluate(() => {
    document.getElementById('cfgBpStrictWait').value = '0';
    document.getElementById('cfgBpStrictMediaReply').value = 'silent';
    document.getElementById('saveBotPersona').click();
  });
  // @ts-ignore
  await expect.poll(() => page.evaluate(() => window.__saved.length)).toBe(2);
  // @ts-ignore
  saved = JSON.parse((await page.evaluate(() => window.__saved))[1].bot_config);
  expect(saved).toEqual({ bp_strict_relevance: true, bp_strict_wait_s: 0, bp_strict_media_reply: 'silent', rq_dedupe: true });
});

test('🤫 Silent for unknown questions saves as bp_silent_unknown and loads back', async ({ page }) => {
  await setup(page, { bp_silent_unknown: true });
  // @ts-ignore
  await page.evaluate(() => populateBotBehaviorPage());
  await expect(page.locator('#cfg_bp_silent_unknown')).toHaveValue('Yes');
  await expect(page.locator('#bpSilentBlock')).toContainText('Silent for unknown questions');
  await page.evaluate(() => { document.getElementById('cfg_bp_silent_unknown').value = 'No'; document.getElementById('saveBotPersona').click(); });
  // @ts-ignore
  await expect.poll(() => page.evaluate(() => window.__saved.length)).toBe(1);
  // @ts-ignore
  expect(JSON.parse((await page.evaluate(() => window.__saved))[0].bot_config)).toEqual({});
});

// 🎚️ Bot mode: Receptionist / Normal / Closer (bp_bot_mode, deleted for Normal).
test('Bot mode: Normal by default, and saving Normal keeps bot_config unchanged', async ({ page }) => {
  await setup(page, { bp_empathy: true });
  // @ts-ignore
  await page.evaluate(() => populateBotBehaviorPage());
  await expect(page.locator('#bpModeCard')).toContainText('🎚️ Bot mode');
  await expect(page.locator('input[name="bpBotMode"][value="normal"]')).toBeChecked();
  await expect(page.locator('#bpReceptionFieldsWrap')).toHaveCSS('display', 'none');
  // @ts-ignore
  await page.evaluate(() => document.getElementById('saveBpMode').click());
  // @ts-ignore
  await expect.poll(() => page.evaluate(() => window.__saved.length)).toBe(1);
  // @ts-ignore
  const saved = await page.evaluate(() => JSON.parse(window.__saved.at(-1).bot_config));
  expect(saved).toEqual({ bp_empathy: true });
});

test('Bot mode: Receptionist saves the mode and fields, and tags the features it turns off', async ({ page }) => {
  await setup(page, { bp_answer_first: true });
  // @ts-ignore
  await page.evaluate(() => populateBotBehaviorPage());
  await page.evaluate(() => { const r = document.querySelector('input[name="bpBotMode"][value="receptionist"]'); r.checked = true; r.dispatchEvent(new Event('change')); });
  await expect(page.locator('#bpReceptionFieldsWrap')).not.toHaveCSS('display', 'none');
  await expect(page.locator('#bpModeAlignNote')).toContainText('Closing Mode');
  await page.evaluate(() => { document.getElementById('cfgBpReceptionFields').value = 'name, location, budget'; document.getElementById('saveBpMode').click(); });
  // @ts-ignore
  await expect.poll(() => page.evaluate(() => window.__saved.length)).toBe(1);
  // @ts-ignore
  const saved = await page.evaluate(() => JSON.parse(window.__saved.at(-1).bot_config));
  expect(saved).toEqual({ bp_answer_first: true, bp_bot_mode: 'receptionist', bp_reception_fields: 'name, location, budget' });
  await expect.poll(() => page.locator('.bp-mode-tag').count()).toBeGreaterThan(0);
  await expect(page.locator('.bp-mode-tag').first()).toContainText('Off in Receptionist');
});
