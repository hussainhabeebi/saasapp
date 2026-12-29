// ✨ Travel Copilot (its own switch inside Travel Intelligence, off by default): absent while off; when on, a
// question runs step by step and a card acts only when its button is pressed.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const file = (f) => 'file://' + path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../' + f);
const OWNER = 'boss@example.com', now = new Date().toISOString(), TOKEN = 'b'.repeat(32);
const KEYS = ['calls', 'rescue', 'links', 'fares', 'guardian', 'connect', 'radar', 'winback', 'learning', 'learn', 'ai'];
const config = (on) => ({ features: { ...Object.fromEntries(KEYS.map((k) => [k, true])), copilot: on }, copilot: { on, who: 'all', per_day: 100 }, stall_days: 2, group_min: 4, winback_days: 45, link_days: 3, template: '', template_lang: 'en', visa_notes: '' });
const board = (on) => ({ ok: true, admin: true, config: config(on), refreshed_at: now, refresh_note: '', calls: [], rescue: [], chosen: [], guardian: [], winback: [], watches: [] });
const brief = (on) => ({ ok: true, features: config(on).features, lead: { id: 1, name: 'Asha Nair', out: 'open' }, score: null, signals: {}, missing: [], past: [], alternatives: [], context: null, context_stale: false, checks: [], actions: [] });
const ACTS = [
  { id: 1, type: 'create_quote', lead_id: 1, name: 'Asha Nair', status: 'waiting', result: {}, currency: 'AED', total: 1240, service_fee: 0, discount: 0, offer: { title: 'Air India Express IX 435', route: 'COK → DXB', date: '2099-01-10', ret: '', pax: 2, total: 1240, bookable: true } },
  { id: 2, type: 'send_message', lead_id: 1, name: 'Asha Nair', status: 'waiting', result: {}, text: 'Hi Asha, <b>AED 1,240</b> for two.', window_open: true, template: '' },
  { id: 3, type: 'option_page', lead_id: 1, name: 'Asha Nair', status: 'waiting', result: {}, pax: 2, documents: '', options: [{ title: 'Direct', price: 620, currency: 'AED', per: 'person', best: true, note: 'No stops' }, { title: 'Group', price: 700, currency: 'AED', per: 'person' }] },
];

function server(on, calls) {
  let step = 0; const acts = structuredClone(ACTS), msgs = [];
  const thread = (working, steps = []) => ({ ok: true, thread: { id: 5, title: 'x', lead_id: 0, working, steps, msgs: structuredClone(msgs) } });
  return async (route) => {
    const r = route.request(), p = new URL(r.url()).pathname.split('/travel-intel/')[1], b = r.postData() ? r.postDataJSON() : null; calls.push({ p, b });
    const say = (json, status = 200) => route.fulfill({ status, json });
    if (p === 'board') return say(board(on)); if (p === 'lead') return say(brief(on));
    if (p === 'copilot/ask') { msgs.push({ role: 'you', text: b.text }); step = 0; return say(thread(true)); }
    if (p === 'copilot/step') { if (++step < 3) return say(thread(true, ['Searching live fares'])); msgs.push({ role: 'copilot', text: 'IX 435 is <i>AED 1,240</i> for two.', steps: ['Searching live fares', 'Searching live fares'], acts }); return say(thread(false)); }
    if (p === 'copilot/approve') { const a = acts.find((x) => x.id === b.act_id); if (a.id === 1) return say({ error: 'The price changed to AED 1,400. No quote was made.' }, 409);
      const act = { ...a, status: 'done', ...(b.text ? { text: b.text } : {}), result: { note: a.id === 3 ? 'Option page is ready.' : 'Sent on WhatsApp.' } }; return say({ ok: true, act, ...(a.id === 3 ? { next: { id: 9, type: 'send_message', lead_id: 1, name: 'Asha Nair', status: 'waiting', result: {}, text: 'Your options:', token: TOKEN, window_open: true } } : {}) }); }
    if (p === 'copilot/log') return say({ ok: true, log: [{ id: 2, by: OWNER, type: 'send_message', status: 'done', name: 'Asha Nair', note: 'Sent on WhatsApp.', at: now }] });
    if (p === 'copilot/threads') return say({ ok: true, threads: [] });
    return say({ error: 'x' }, 404);
  };
}
async function dash(page, on) {
  const calls = [], errors = []; page.on('pageerror', (e) => errors.push(e.message));
  await page.route('**/*', (r) => (r.request().url().startsWith('file://') ? r.continue() : r.abort()));
  await page.route('**/travel-intel/**', server(on, calls));
  await page.goto(file('dashboard.html'), { waitUntil: 'domcontentloaded' });
  await page.evaluate((OWNER) => {
    document.getElementById('app').classList.add('show'); document.getElementById('gate')?.style.setProperty('display', 'none');
    clientId = 7; myEmail = OWNER; sessionToken = 't'; clientRecord = { industry: 'travel', authentik_email: OWNER, deal_currency: 'AED', travel_intel_enabled: 'Yes' };
    allLeads = [{ Id: 1, Name: 'Asha', Phone: '971501234567', Owner: OWNER, Date: new Date().toISOString(), Stage: 'new' }]; tvApply(); navigate('tvintel');
  }, OWNER);
  await expect(page.locator('#xiBody [role=tab]').first()).toBeVisible();
  if (on) await page.getByRole('tab', { name: /Copilot/ }).click();
  return { calls, errors };
}

test('off: Travel Intelligence has no Copilot tab, button or request', async ({ page }) => {
  const { calls } = await dash(page, false);
  await expect(page.getByRole('tab', { name: /Copilot/ })).toHaveCount(0);
  await page.evaluate(() => openDetail(1)); await expect(page.locator('#detailTravelIntel')).toContainText('Trip brief');
  await expect(page.locator('#detailTravelIntel [data-a=copilot]')).toHaveCount(0);
  expect(calls.some((c) => c.p.startsWith('copilot'))).toBe(false);
});

test('on: ask, watch the steps, approve cards one by one', async ({ page }) => {
  const { calls, errors } = await dash(page, true), box = page.locator('.xc');
  await box.locator('[data-c-in]').fill('Asha wants something cheaper to Dubai'); await box.locator('[data-c-in]').press('Enter');
  await expect(box).toContainText('IX 435 is <i>AED 1,240</i> for two.'); // text, never HTML
  expect(calls.filter((c) => c.p === 'copilot/step').length).toBe(3); expect(calls.some((c) => c.p === 'copilot/approve')).toBe(false);
  const msg = box.locator('[data-act="2"]'); await msg.locator('textarea').fill('Hi Asha, my own words');
  await box.locator('[data-act="1"]').getByRole('button', { name: 'Save quote' }).click();
  await expect(box.locator('[data-act="1"]')).toContainText('price changed to AED 1,400');
  await expect(msg.locator('textarea')).toHaveValue('Hi Asha, my own words'); // an edit survives the redraw
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT, fullPage: true });
  await msg.getByRole('button', { name: 'Send on WhatsApp' }).click(); await expect(msg).toContainText('✓ Sent on WhatsApp.');
  expect(calls.filter((c) => c.p === 'copilot/approve').at(-1).b).toEqual({ act_id: 2, text: 'Hi Asha, my own words' });
  await box.getByRole('button', { name: 'Create page' }).click();
  await expect(box.locator('[data-act="9"] textarea')).toHaveValue(new RegExp(`trip-options\\.html\\?t=${TOKEN}$`));
  await page.getByRole('tab', { name: /Call now/ }).click(); await page.getByRole('tab', { name: /Copilot/ }).click();
  await expect(box).toContainText('IX 435'); // the conversation is still there
  await page.getByText('What the team approved here').click(); await expect(page.locator('#xiList')).toContainText('send message · Asha Nair · done');
  expect(errors).toEqual([]);
});

test('a question left half-way continues when the tab is opened again', async ({ page }) => {
  await dash(page, true); const box = page.locator('.xc');
  await page.evaluate(() => { document.querySelector('.xc [data-c-in]').value = 'hello there'; document.querySelector('.xc [data-c=ask]').click(); xiTab('calls'); });
  await page.waitForTimeout(400); await page.getByRole('tab', { name: /Copilot/ }).click();
  await expect(box).toContainText('IX 435 is');
});

test('trip brief: Ask Copilot is about this customer and survives a redraw', async ({ page }) => {
  const { calls } = await dash(page, true); await page.evaluate(() => openDetail(1));
  const el = page.locator('#detailTravelIntel'); await el.locator('[data-a=copilot]').click();
  await el.getByRole('button', { name: 'Is anything pending or missing for this customer?' }).click();
  await expect(el).toContainText('IX 435 is'); expect(calls.find((c) => c.p === 'copilot/ask').b).toMatchObject({ lead_id: 1, text: 'Is anything pending or missing for this customer?' });
});

test('settings: Copilot starts at Off and is saved with who may use it', async ({ page }) => {
  let saved = null;
  await page.route('**/*', async (route) => {
    const u = route.request().url(); if (u.startsWith('file://')) return route.continue();
    if (u.endsWith('/live-travel/bootstrap')) return route.fulfill({ json: { suppliers: [], searches: [], quotes: [], bookings: [], service_requests: [], wallet: [], wallet_entries: [], agents: [], commissions: [], currency_settings: { default_currency: 'AED' }, supported_currencies: ['AED'] } });
    if (u.endsWith('/travel-intel/settings')) { if (route.request().method() === 'PUT') saved = route.request().postDataJSON(); return route.fulfill({ json: { is_travel_account: true, can_change: true, enabled: true, config: config(false), features: KEYS.map((k) => [k, k]) } }); }
    return route.abort();
  });
  await page.goto(file('live-travel-agency.html') + '?client=7&token=t');
  await page.getByRole('button', { name: '⚙️ Travel Settings' }).click(); await page.getByRole('button', { name: '🧠 Travel Intelligence' }).click();
  await expect(page.locator('#xiCop')).toHaveValue('0');
  await page.locator('#xiCop').selectOption('admins'); await page.locator('#xiCopDay').fill('40'); await page.getByRole('button', { name: 'Save settings' }).click();
  await expect.poll(() => saved?.config.copilot).toEqual({ on: true, who: 'admins', per_day: '40' });
});
