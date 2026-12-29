// 🧠 Travel Intelligence (optional): nothing appears and nothing is requested while it is off; when on,
// the settings tab, the board, the trip brief (profile + Inbox) and the customer's option page work.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const file = (f) => 'file://' + path.resolve(__dirname, '../' + f);
const OWNER = 'boss@example.com';
const d = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
const h = (n) => new Date(Date.now() - n * 36e5).toISOString();
const FEATURES = ['calls', 'rescue', 'links', 'fares', 'guardian', 'connect', 'radar', 'winback', 'learning', 'learn', 'ai'];
const CONFIG = { features: Object.fromEntries(FEATURES.map((k) => [k, true])), stall_days: 2, group_min: 4, winback_days: 45, link_days: 3, template: '', template_lang: 'en', visa_notes: '' };
const L = { id: 1, name: 'Asha Nair', phone: '971501234567', owner: OWNER, label: 'Dubai', route: 'Kochi → Dubai', depart: d(12), ret: '', status: 'quote_sent' };
const BOARD = { ok: true, admin: true, config: CONFIG, refreshed_at: h(0.1), refresh_note: '', open: 2,
  calls: [{ ...L, score: 72, level: 'hot', why: [{ p: 26, t: 'Waiting for our reply for 2 h: “is it <b>direct</b>?”' }, { p: 16, t: 'Travels in 12 days' }], best_agent: null }],
  rescue: [{ ...L, reason: 'price', label: 'Price', days: 3, quote: 'too expensive', score: 48, options: 1 }],
  chosen: [], guardian: [{ ...L, days: 12, booked: true, issues: [{ level: 'error', message: 'Asha: passport expires during the trip.' }] }],
  winback: [{ ...L, id: 5, name: 'Old Friend', why: 'Usually travels every 6 months; last trip 3 Jul 2026', days: 9 }], watches: [] };
const BRIEF = { ok: true, features: CONFIG.features, lead: { ...L, out: 'open', opt: false }, score: BOARD.calls[0], stall: { reason: 'price', label: 'Price', days: 3, quote: 'too expensive' },
  signals: { pax: 2, budget: 900, budget_cur: 'AED', budget_pp: true }, missing: [], past: [], last_price: { amount: 2000, per_person: 1000, pax: 2, currency: 'AED', at: h(70), kind: 'fare' }, band: { n: 12, currency: 'AED', low: 850, high: 1100 },
  verdict: { level: 'usual', text: 'A usual price. Similar trips here were mostly AED 850–AED 1,100 per person.' }, alternatives: [{ title: 'Kochi → Dubai', date: d(13), price: 700, currency: 'AED', save: 300, why: 'AED 300 less per person than the last quote · 1 day later' }],
  context: null, context_stale: true, link: null, watch: null, checks: [], visa_note: '', best_agent: null, actions: [] };

const CTX = { summary: 'Wants Dubai for two, finds it <i>costly</i>', language: 'Malayalam', needs: ['Direct flight'], worries: [{ type: 'price', quote: 'വില കൂടുതലാണ്' }], questions: [], promised: [], next_step: 'Offer a cheaper date' };

const CONN = { records: [{ m: 'umrah', id: 5, ref: 'UO-5', title: 'Umrah · <b>Gold</b>', module: 'Umrah & Visa Ops', status: 'confirmed', depart: '2099-01-08', ret: '2099-01-18', due: 600, currency: 'AED', open: { page: 'tvumrahops', kind: 'booking', id: 5 },
  issues: [{ key: 'balance', level: 'error', text: 'Balance AED 600 still to pay', say: true }, { key: 'depart', level: 'info', text: 'Travels tomorrow', auto: true }] }],
  profiles: [{ id: 3, name: 'Asha Nair', likes: ['Meal: Vegetarian'], open: { page: 'profiles', kind: 'profile', id: 3 } }], extras: [{ kind: 'visa', title: 'UAE tourist visa', price: 350, currency: 'AED', note: '3 days' }], followups: [] };
const CARE = [{ id: 1, name: 'Asha Nair', phone: '971501234567', label: 'Umrah · Gold', ref: 'UO-5', module: 'Umrah & Visa Ops', depart: '2099-01-08', open: { page: 'tvumrahops', kind: 'booking', id: 5 }, issues: CONN.records[0].issues.slice(0, 1) }];

function intel(calls, over = {}) {
  return async (route) => {
    const r = route.request(), u = new URL(r.url()), p = u.pathname.split('/travel-intel/')[1], body = r.postData() ? r.postDataJSON() : null;
    calls.push({ p, m: r.method(), body });
    const read = calls.some((c) => c.p === 'context');
    const out = { board: BOARD, lead: read ? { ...BRIEF, context: CTX, context_stale: false } : BRIEF, context: { ok: true, context: { ...CTX, fresh: true } }, draft: { ok: true, kind: body?.kind, reason: body?.reason, text: body?.ai ? 'AI text' : 'Hi Asha, we have AED 700 per person.', ai: !!body?.ai, window_open: true, template: '' }, send: { ok: true, via: 'chat', note: '' },
      link: { ok: true, token: 'a'.repeat(32), text: 'Hi Asha, here are your options:' }, snooze: { ok: true }, remind: { ok: true },
      radar: { ok: true, destinations: [{ label: 'Dubai', now: 9, trend: 80, rate: 22, note: 'Going up' }], groups: [{ label: 'Dubai', from: d(9), to: d(12), pax: 5, leads: [{ id: 1, name: 'Asha', pax: 2 }] }] },
      results: { ok: true, days: 90, total: 20, won: 6, lost: 4, reasons: [{ label: 'Price', n: 3 }], destinations: [], agents: [], results: { sent: 5, replied: 3, won: 1, by: [{ label: 'Price', sent: 5, replied: 3, won: 1 }] } },
      fares: { ok: true, label: 'Dubai', fare: { n: 12, currency: 'AED', low: 850, high: 1100, min: 700, won: null }, package: null, rows: [{ src: 'trip', at: h(9), travel_date: d(3), amount: 2000, per_person: 1000, currency: 'AED', won: 1 }], places: [{ key: 'DXB', label: 'Dubai', n: 12 }] }, ...over }[p];
    return out ? route.fulfill({ json: out }) : route.fulfill({ status: 404, json: { error: 'x' } });
  };
}
async function dash(page, on, over) {
  const calls = [], errors = []; page.on('pageerror', (e) => errors.push(e.message));
  await page.route('**/*', (r) => (r.request().url().startsWith('file://') ? r.continue() : r.abort()));
  await page.route('**/travel-intel/**', intel(calls, over));
  await page.goto(file('dashboard.html'), { waitUntil: 'domcontentloaded' });
  await page.evaluate(({ OWNER, on }) => {
    document.getElementById('app').classList.add('show'); document.getElementById('gate')?.style.setProperty('display', 'none');
    clientId = 7; myEmail = OWNER; sessionToken = 't'; clientRecord = { industry: 'travel', ta_enabled: 'No', authentik_email: OWNER, deal_currency: 'AED', ...(on ? { travel_intel_enabled: 'Yes' } : {}) };
    allLeads = [{ Id: 1, Name: 'Asha', Phone: '971501234567', Owner: OWNER, Date: new Date().toISOString(), Stage: 'new' }];
    tvApply();
  }, { OWNER, on });
  return { calls, errors };
}

test('off: no menu entry, page, card or request anywhere', async ({ page }) => {
  const { calls } = await dash(page, false);
  await page.evaluate(() => { navigate('travelhome'); openDetail(1); });
  await expect(page.locator('#modalDetail')).toBeVisible();
  await expect(page.locator('#detailTravelIntel')).toBeHidden();
  expect(await page.evaluate(() => [!!document.getElementById('xiHome'), !!document.getElementById('pageTvintel'), document.getElementById('travelNav').textContent.includes('Travel Intelligence'), document.getElementById('moreSheet').textContent.includes('Travel Intelligence')])).toEqual([false, false, false, false]);
  expect(calls).toEqual([]);
});

test('on: board tabs, brief, message sent only after Send, option page link', async ({ page }) => {
  const { calls, errors } = await dash(page, true);
  await page.evaluate(() => navigate('travelhome'));
  await expect(page.locator('#xiHome')).toContainText('Asha Nair');
  await page.locator('#xiHome .tv-row').click();
  const list = page.locator('#xiList');
  await expect(list).toContainText('is it <b>direct</b>?'); // shown as text, never as HTML
  await expect(list.locator('[data-x=ctx]')).toContainText('finds it <i>costly</i>'); await expect(list.locator('[data-x=ctx]')).toContainText('Offer a cheaper date');
  expect(calls.filter((c) => c.p === 'context').length).toBe(1);
  await expect(list.locator('.xi')).toContainText('A usual price'); // opened from Today → the brief is open
  await page.getByRole('tab', { name: /Deal rescue/ }).click();
  await expect(list).toContainText('quiet for 3 days');
  await list.getByRole('button', { name: 'Write message' }).click();
  await list.locator('[data-a=draft]').click();
  await expect(list.locator('[data-x=text]')).toHaveValue('AI text');
  await list.getByRole('button', { name: 'Standard message' }).click();
  await expect(list.locator('[data-x=text]')).toHaveValue(/AED 700/);
  expect(calls.some((c) => c.p === 'send')).toBe(false);
  await list.locator('[data-x=text]').fill('My own words');
  await list.getByRole('button', { name: 'Send on WhatsApp' }).click();
  await expect.poll(() => calls.find((c) => c.p === 'send')?.body).toEqual({ lead_id: 1, kind: 'rescue', reason: 'price', text: 'My own words' });
  await list.getByRole('button', { name: 'Make option page' }).click();
  await expect(list.locator('[data-x=opt]')).toHaveCount(2);
  await list.getByRole('button', { name: 'Create page' }).click();
  await expect(list.locator('[data-x=text]')).toHaveValue(/trip-options\.html\?t=a{32}$/);
  expect(calls.find((c) => c.p === 'link').body.options.map((o) => [o.price, o.best])).toEqual([['1000', true], ['700', false]]);
  await page.getByRole('tab', { name: /Trip guardian/ }).click(); await expect(list).toContainText('passport expires during the trip');
  await page.getByRole('tab', { name: /Next trips/ }).click(); await list.getByRole('button', { name: 'Write message' }).click(); await expect(list.locator('textarea')).toHaveValue('AI text');
  await page.getByRole('tab', { name: /Demand/ }).click(); await expect(list).toContainText('Could travel together');
  await page.getByRole('tab', { name: /Results/ }).click(); await expect(list).toContainText('Booked after a message');
  await page.getByRole('tab', { name: /Fare memory/ }).click(); await page.locator('#xiDest').fill('Dubai'); await page.locator('#xiDest').press('Enter'); await expect(list).toContainText('AED 850 – AED 1,100');
  await page.evaluate(() => openDetail(1)); await expect(page.locator('#detailTravelIntel')).toContainText('Trip brief');
  expect(errors).toEqual([]);
});

test('switched on in Travel Settings: menu follows; outside the 24-hour window without a template Send is blocked', async ({ page }) => {
  const { calls } = await dash(page, false, { draft: { ok: true, kind: 'rescue', reason: 'price', text: 'Hello', window_open: false, template: '' } });
  await page.evaluate(() => window.postMessage({ type: 'xi:settings', enabled: true }, '*'));
  await expect.poll(() => page.evaluate(() => document.getElementById('travelNav').textContent.includes('Travel Intelligence'))).toBe(true);
  await page.evaluate(() => { xiGo('rescue', 1); });
  await page.locator('#xiList [data-a=draft]').click();
  await expect(page.locator('#xiList')).toContainText('24-hour window is closed');
  await expect(page.locator('#xiList [data-a=send]')).toBeDisabled();
  expect(calls.some((c) => c.p === 'send')).toBe(false);
});

test('settings tab: off by default, saves the switch and options', async ({ page }) => {
  let saved = null; const names = FEATURES.map((k) => [k, k]);
  await page.route('**/*', async (route) => {
    const u = route.request().url(); if (u.startsWith('file://')) return route.continue();
    if (u.endsWith('/live-travel/bootstrap')) return route.fulfill({ json: { suppliers: [], searches: [], quotes: [], bookings: [], service_requests: [], wallet: [], wallet_entries: [], agents: [], commissions: [], currency_settings: { default_currency: 'AED' }, supported_currencies: ['AED'] } });
    if (u.endsWith('/travel-intel/settings')) { if (route.request().method() === 'PUT') saved = route.request().postDataJSON(); return route.fulfill({ json: { is_travel_account: true, can_change: true, enabled: !!saved?.enabled, config: CONFIG, features: names } }); }
    return route.abort();
  });
  await page.goto(file('live-travel-agency.html') + '?client=7&token=t');
  await page.getByRole('button', { name: '⚙️ Travel Settings' }).click();
  await page.getByRole('button', { name: '🧠 Travel Intelligence' }).click();
  await expect(page.locator('#xiOn')).toHaveValue('0'); await expect(page.locator('#xiBadge')).toHaveText('Off');
  await page.locator('#xiOn').selectOption('1'); await page.locator('[data-xif=radar]').uncheck(); await page.locator('#xiStall').fill('4');
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.locator('#xiBadge')).toHaveText('On');
  expect([saved.enabled, saved.config.features.radar, saved.config.features.calls, saved.config.stall_days]).toEqual([true, false, true, '4']);
});

for (const on of [true, false]) test(`Inbox: the brief ${on ? 'shows and survives a redraw' : 'is absent while off'}`, async ({ page }) => {
  const calls = [], msg = [{ role: 'user', content: 'Hello', ts: h(1) }], lead = { Id: 1, ClientId: '7', Name: 'Asha', Phone: '971501234567', ConversationID: '55', LastMsgAt: h(1), ConvHistory: JSON.stringify(msg) };
  await page.route('**/*', async (route) => {
    const u = new URL(route.request().url()); if (u.protocol === 'file:') return route.continue();
    if (u.pathname.endsWith('/session/me')) return route.fulfill({ json: { email: OWNER, client: { authentik_email: OWNER, industry: 'travel', ...(on ? { travel_intel_enabled: 'Yes' } : {}) } } });
    if (/\/records$/.test(u.pathname)) return route.fulfill({ json: { list: [lead] } });
    if (u.pathname.endsWith('/chat/messages')) return route.fulfill({ json: { messages: msg } });
    return route.abort();
  });
  await page.route('**/travel-intel/**', intel(calls));
  await page.goto(file('chats.html') + '?client=7&token=t', { waitUntil: 'domcontentloaded' });
  await page.locator('#list .contact', { hasText: 'Asha' }).click();
  await expect(page.locator('#thread .bubble-row')).toHaveCount(1);
  await page.evaluate(() => toggleInfo(true));
  if (!on) { await expect(page.locator('#infoPanel')).toContainText('Contact'); await expect(page.locator('#xiInfo')).toHaveCount(0); expect(calls).toEqual([]); return; }
  await page.locator('#xiInfo [data-a=draft]').click(); await page.locator('#xiInfo [data-x=text]').fill('half typed');
  await page.evaluate(() => renderInfo());
  await expect(page.locator('#xiInfo [data-x=text]')).toHaveValue('half typed');
  expect(calls.filter((c) => c.p === 'context').length).toBe(1);
});

test('customer page: totals, vote, choose, ask; an expired page only shows', async ({ page }) => {
  const bodies = [], P = { agency: { name: 'Sky Tours', logo: '', accent: '' }, title: 'Dubai trip', name: 'Asha', pax: 2, note: '', documents: 'Passport copy', valid_until: d(3), expired: false, choice: '',
    options: [{ id: 'o1', title: 'Budget <i>x</i>', price: 700, currency: 'AED', per: 'person', extras: [], note: '', best: true, total: 1400, cheapest: true, votes: [] }, { id: 'o2', title: 'Comfort', price: 900, currency: 'AED', per: 'person', extras: [], note: '', best: false, total: 1800, cheapest: false, votes: [] }] };
  await page.route('**/travel-intel/public**', async (r) => { const b = r.request().postData() ? r.request().postDataJSON() : null; if (b) bodies.push(b); if (b?.action === 'vote' && !b.name) return r.fulfill({ status: 400, json: { error: 'Enter your name to vote.' } }); if (b?.action === 'choose') P.choice = b.option_id; if (b?.action === 'vote') P.options[1].votes = [b.name]; return r.fulfill({ json: { ok: true, page: P } }); });
  await page.goto(file('trip-options.html') + '?t=' + 'a'.repeat(32));
  await expect(page.locator('.opt').first()).toContainText('AED 1,400'); await expect(page.locator('.opt i')).toHaveCount(0);
  await page.locator('[data-v=o2]').click(); await expect(page.locator('#msg')).toHaveText('Enter your name to vote.');
  await page.locator('#n').fill('Mum'); await page.locator('[data-v=o2]').click(); await expect(page.locator('.opt').nth(1)).toContainText('👍 Mum');
  await page.locator('[data-c=o2]').click(); await expect(page.locator('[data-c=o2]')).toHaveText('✓ Chosen');
  await page.locator('#q').fill('Is breakfast included?'); await page.locator('#ask').click(); await expect(page.locator('#msg')).toContainText('Question sent');
  expect(bodies.at(-1)).toMatchObject({ action: 'ask', text: 'Is breakfast included?', name: 'Mum' });
  P.expired = true; await page.reload(); await expect(page.locator('main')).toContainText('have expired'); await expect(page.locator('button')).toHaveCount(0);
});

test('customer care: other modules in the brief, a care message, open the booking, remind me', async ({ page }) => {
  BOARD.care = CARE; BRIEF.connected = CONN;
  try {
    const { calls, errors } = await dash(page, true);
    await page.evaluate(() => { window.__go = []; navigate('tvintel'); });
    await page.getByRole('tab', { name: /Customer care/ }).click();
    const row = page.locator('[data-care]'); await expect(row).toContainText('Balance AED 600 still to pay');
    await row.getByRole('button', { name: 'Help this customer' }).click();
    const conn = row.locator('[data-x=conn]');
    await expect(conn).toContainText('Umrah · <b>Gold</b>'); await expect(conn).toContainText('Meal: Vegetarian'); await expect(conn).toContainText('UAE tourist visa'); await expect(conn).toContainText('sends this reminder itself');
    await expect(conn.locator('[data-a=care]')).toHaveCount(1); await conn.locator('[data-a=care]').click();
    await expect(row.locator('[data-x=text]')).toBeVisible();
    expect(calls.find((c) => c.p === 'draft').body).toMatchObject({ kind: 'care', module: 'umrah', record: '5', issue: 'balance' });
    expect(calls.some((c) => c.p === 'send')).toBe(false);
    if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT, fullPage: true });
    await conn.getByRole('button', { name: /Remind me/ }).click(); await expect.poll(() => calls.some((c) => c.p === 'remind')).toBe(true);
    await page.evaluate(() => { clientRecord.ta_enabled = 'Yes'; clientRecord.umrah_ops_enabled = 'Yes'; window.tvSearchGo = (x) => window.__go.push(x.open); });
    await row.getByRole('button', { name: 'Open booking' }).click();
    expect(await page.evaluate(() => window.__go)).toEqual([{ page: 'tvumrahops', kind: 'booking', id: 5 }]);
    expect(errors).toEqual([]);
  } finally { delete BOARD.care; delete BRIEF.connected; }
});
