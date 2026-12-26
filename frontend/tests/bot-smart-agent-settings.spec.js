// Settings → Persona & Tone → 🧠 Smarter WhatsApp agent (cloudflare-worker/bot-persona.js bpSmartConfig).
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dashboardUrl = 'file://' + path.resolve(__dirname, '../dashboard.html');
const KEYS = ['bp_wa_reactions', 'bp_wa_quote', 'bp_let_me_check', 'bp_learn_voice'];
const SAMPLES = [
  { id: 1, text: 'Sheri dear, ₹899 aanu 😊', customer_text: 'rate?', source: 'manual', enabled: 1, created_at: '2026-11-20T10:00:00Z' },
  { id: 2, text: 'Hi dear, will send pics now', customer_text: '', source: 'agent', enabled: 1, created_at: '2026-11-21T10:00:00Z' },
];

async function setup(page, botConfig) {
  await page.route('**/*', route => {
    const u = new URL(route.request().url());
    if (u.protocol === 'file:') return route.continue();
    if (u.pathname.startsWith('/bp-voice/')) {
      // @ts-ignore
      const body = route.request().postData() ? JSON.parse(route.request().postData()) : null;
      if (u.pathname === '/bp-voice/describe') return route.fulfill({ json: { ok: true, notes: '- Start with "Hi dear"' } });
      const samples = u.pathname === '/bp-voice/add' ? [{ id: 3, text: body.text, customer_text: body.customer_text, source: 'manual', enabled: 1, created_at: '2026-11-25' }, ...SAMPLES]
        : u.pathname === '/bp-voice/delete' ? SAMPLES.filter(s => s.id !== body.id) : SAMPLES;
      return route.fulfill({ json: { ok: true, samples } });
    }
    return route.fulfill({ json: { list: [] } });
  });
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

test('the card has four switches, all off by default', async ({ page }) => {
  await setup(page, {});
  const card = page.locator('#bpSmartCard');
  await expect(card).toContainText('🧠 Smarter WhatsApp agent');
  for (const key of KEYS) await expect(card.locator('#cfg_' + key)).toHaveValue('No');
  // "Turn all on" of the Human-like chat card leaves these alone
  // @ts-ignore
  await page.evaluate(() => bpApplyAll());
  for (const key of KEYS) await expect(card.locator('#cfg_' + key)).toHaveValue('No');
});

test('saved switches and tone notes load; Save keeps other settings and drops empty notes', async ({ page }) => {
  await setup(page, { bp_let_me_check: true, bp_voice_notes: 'Short and warm', bp_empathy: true });
  // @ts-ignore
  await page.evaluate(() => populateBotBehaviorPage());
  await expect(page.locator('#cfg_bp_let_me_check')).toHaveValue('Yes');
  await expect(page.locator('#cfgBpVoiceNotes')).toHaveValue('Short and warm');
  await expect(page.locator('#bpVoiceList')).toContainText('Sheri dear');
  await expect(page.locator('#bpVoiceList')).toContainText('✍️ Yours');
  await expect(page.locator('#bpVoiceList')).toContainText('🤖 Learned');
  await page.evaluate(() => {
    document.getElementById('cfg_bp_let_me_check').value = 'No';
    document.getElementById('cfg_bp_learn_voice').value = 'Yes';
    document.getElementById('cfg_bp_wa_reactions').value = 'Yes';
    document.getElementById('cfgBpVoiceNotes').value = '  ';
    document.getElementById('saveBotSmart').click();
  });
  // @ts-ignore
  await expect.poll(() => page.evaluate(() => window.__saved.length)).toBe(1);
  // @ts-ignore
  const saved = JSON.parse((await page.evaluate(() => window.__saved))[0].bot_config);
  expect(saved).toEqual({ bp_learn_voice: true, bp_wa_reactions: true, bp_empathy: true });
});

test('samples can be added and deleted, and the tone can be described', async ({ page }) => {
  await setup(page, {});
  // @ts-ignore
  await page.evaluate(() => populateBotBehaviorPage());
  await page.evaluate(() => {
    document.getElementById('bpVoiceNewText').value = 'Undo dear, size 6 ready aanu';
    document.getElementById('bpVoiceAdd').click();
  });
  await expect(page.locator('#bpVoiceList')).toContainText('size 6 ready');
  await expect(page.locator('#bpVoiceMsg')).toContainText('added');
  page.on('dialog', d => d.accept());
  // @ts-ignore
  await page.evaluate(() => bpVoiceDelete(2));
  await expect(page.locator('#bpVoiceList')).not.toContainText('will send pics');
  await page.evaluate(() => document.getElementById('bpVoiceDescribe').click());
  await expect(page.locator('#cfgBpVoiceNotes')).toHaveValue('- Start with "Hi dear"');
});
