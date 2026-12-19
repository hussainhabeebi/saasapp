// Settings → Persona & Tone → 🛡️ Answer quality & safety (cloudflare-worker/bot-quality.js bqConfig).
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dashboardUrl = 'file://' + path.resolve(__dirname, '../dashboard.html');
const KEYS = ['bq_facts_only', 'bq_smart_handover', 'bq_no_repeat_ask', 'bq_returning', 'bq_next_step', 'bq_chat_scores', 'bq_learn_corrections', 'bq_limits'];
const CORRECTIONS = [
  { id: 1, customer_text: 'Oman visa price?', bot_text: 'AED 300', staff_text: 'AED 350 now', staff_name: 'Ravi', enabled: 1, created_at: '2026-11-20T10:00:00Z' },
  { id: 2, customer_text: '', bot_text: 'Noted.', staff_text: 'Shall I book 12 Dec?', staff_name: '', enabled: 1, created_at: '2026-11-21T10:00:00Z' },
];

async function setup(page, botConfig) {
  await page.route('**/*', route => {
    const u = new URL(route.request().url());
    if (u.protocol === 'file:') return route.continue();
    if (u.pathname.startsWith('/bq-corrections/')) {
      // @ts-ignore
      const body = route.request().postData() ? JSON.parse(route.request().postData()) : null;
      const corrections = u.pathname === '/bq-corrections/delete' ? CORRECTIONS.filter(x => x.id !== body.id)
        : u.pathname === '/bq-corrections/toggle' ? CORRECTIONS.map(x => x.id === body.id ? { ...x, enabled: body.enabled ? 1 : 0 } : x) : CORRECTIONS;
      return route.fulfill({ json: { ok: true, corrections } });
    }
    return route.fulfill({ json: { list: [] } });
  });
  await page.goto(dashboardUrl, { waitUntil: 'domcontentloaded' });
  await page.evaluate(bc => {
    // @ts-ignore
    clientId = '7'; myEmail = 'boss@x.com'; sessionToken = 'tok';
    // @ts-ignore
    clientRecord = { client_name: 'Tripcod', industry: 'travel', bot_config: JSON.stringify(bc), authentik_email: 'boss@x.com' };
    // @ts-ignore
    window.__saved = []; patchClient = async (f) => { window.__saved.push(f); clientRecord = { ...clientRecord, ...f }; };
  }, botConfig);
}

test('the card has eight switches, all off by default', async ({ page }) => {
  await setup(page, {});
  // @ts-ignore
  await page.evaluate(() => populateBotBehaviorPage());
  const card = page.locator('#bqCard');
  await expect(card).toContainText('Answer quality');
  for (const text of ['Only answer from known facts', 'Hand over when the bot is unsure', 'Never ask twice', 'Remember returning customers',
    'Always end with a next step', 'Rate the bot', 'Learn from staff corrections', 'Daily limits'])
    await expect(card).toContainText(text);
  for (const key of KEYS) await expect(card.locator('#cfg_' + key)).toHaveValue('No');
  await expect(page.locator('#cfgBqLimitChat')).toHaveValue('30');
  await expect(page.locator('#cfgBqLimitDay')).toHaveValue('500');
  await expect(page.locator('#cfgBqLimitAi')).toHaveValue('1500');
});

test('saved switches and limits load; Save keeps other settings and drops default limits', async ({ page }) => {
  await setup(page, { bq_facts_only: true, bq_limits: true, bq_limit_chat: 10, bp_empathy: true, rq_dedupe: true });
  // @ts-ignore
  await page.evaluate(() => populateBotBehaviorPage());
  await expect(page.locator('#cfg_bq_facts_only')).toHaveValue('Yes');
  await expect(page.locator('#cfg_bq_limits')).toHaveValue('Yes');
  await expect(page.locator('#cfgBqLimitChat')).toHaveValue('10');
  await page.evaluate(() => {
    document.getElementById('cfg_bq_facts_only').value = 'No';
    document.getElementById('cfg_bq_smart_handover').value = 'Yes';
    document.getElementById('cfgBqLimitChat').value = '30';
    document.getElementById('cfgBqLimitAi').value = '500';
    document.getElementById('saveBotQuality').click();
  });
  // @ts-ignore
  await expect.poll(() => page.evaluate(() => window.__saved.length)).toBe(1);
  // @ts-ignore
  let saved = JSON.parse((await page.evaluate(() => window.__saved))[0].bot_config);
  expect(saved).toEqual({ bq_smart_handover: true, bq_limits: true, bq_limit_ai: 500, bp_empathy: true, rq_dedupe: true });
  // Limits off → no limit numbers are kept.
  await page.evaluate(() => {
    document.getElementById('cfg_bq_limits').value = 'No';
    document.getElementById('saveBotQuality').click();
  });
  // @ts-ignore
  await expect.poll(() => page.evaluate(() => window.__saved.length)).toBe(2);
  // @ts-ignore
  saved = JSON.parse((await page.evaluate(() => window.__saved))[1].bot_config);
  expect(saved).toEqual({ bq_smart_handover: true, bp_empathy: true, rq_dedupe: true });
});

test('learned corrections are listed and can be switched off or deleted', async ({ page }) => {
  await setup(page, { bq_learn_corrections: true });
  // @ts-ignore
  await page.evaluate(() => populateBotBehaviorPage());
  const list = page.locator('#bqCorrectionsList');
  await expect(list).toContainText('Bot said: AED 300');
  await expect(list).toContainText('Team replied: AED 350 now');
  await expect(list).toContainText('Ravi');
  // @ts-ignore
  await page.evaluate(() => bqCorrectionToggle(1));
  await expect(page.locator('#bqCorrectionsMsg')).toContainText('Switched off');
  await expect(list.locator('[data-id="1"]')).toContainText('off');
  page.on('dialog', d => d.accept());
  // @ts-ignore
  await page.evaluate(() => bqCorrectionDelete(2));
  await expect(list).not.toContainText('Shall I book 12 Dec?');
});

test('changing a switch saves at once without pressing Save, and keeps other settings', async ({ page }) => {
  await setup(page, { bp_empathy: true });
  // @ts-ignore
  await page.evaluate(() => populateBotBehaviorPage());
  await page.evaluate(() => {
    const sel = document.getElementById('cfg_bq_facts_only');
    sel.value = 'Yes'; sel.dispatchEvent(new Event('change'));
  });
  // @ts-ignore
  await expect.poll(() => page.evaluate(() => window.__saved.length)).toBe(1);
  // @ts-ignore
  const saved = JSON.parse((await page.evaluate(() => window.__saved))[0].bot_config);
  expect(saved).toEqual({ bq_facts_only: true, bp_empathy: true });
  await expect.poll(() => page.evaluate(() => document.querySelector('#cfg_bq_facts_only + .save-msg').textContent)).toBe('✓ Saved');
});
