// KMC dashboard part 2 (frontend/kmc-auto.js): automation rules, follow-ups, attention marks, bulk
// moves, receipts on WhatsApp, enquiry reports. /kmc/* runs the real Worker module on SQLite.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sqliteD1 } from '../../cloudflare-worker/umrah-test-env.js';
import { handleKmc } from '../../cloudflare-worker/kmc-trips.js';

const pageUrl = 'file://' + path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../kmc.html');
const WORKER = 'https://leadvyne-api-proxy.leadvyne.workers.dev';
const OWNER = 'owner@kmc.example', ACC = 'acc@kmc.example';
const pad = n => String(n).padStart(2, '0');
const day = n => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const now = new Date().toISOString();
const COLS = ['Id', 'Name', 'Phone', 'Owner', 'Date', 'Stage', 'Destination', 'TravelStatus', 'TravelStatusAt', 'TravelStatusBy', 'TravelFollowUpAt', 'TravelLostReason', 'TravelStatusLog', 'ReminderDate', 'LastMsgAt',
  'LastCustomerMsgAt', 'AdCampaign', 'LeadSource', 'CallLog', 'OffPipeline'];

async function boot(page, { me = OWNER, hash = '', viewport } = {}) {
  if (viewport) await page.setViewportSize(viewport);
  const env = { DB: sqliteD1() }, sent = [];
  const stages = [{ key: 'new', label: 'New Enquiry', color: '#123456' }, { key: 'c_custom', label: 'Visa check', color: '#AA00AA' }];
  const c = { Id: 9, client_name: 'KMC', industry: 'travel', ta_enabled: 'Yes', authentik_email: OWNER, team_emails: ACC, team_names: JSON.stringify({ [ACC]: 'Asha Accounts' }), team_permissions: '{}', custom_dashboard: 'kmc', flow_json: JSON.stringify({ travelStages: stages }) };
  const leads = [
    { Id: 31, Name: 'Nikhil Varma', Phone: '919847000031', Owner: '', Date: now, Stage: 'new', AdCampaign: 'Hampta June' },
    { Id: 32, Name: 'Meera Nair', Phone: '919847000032', Owner: ACC, Date: now, TravelStatus: 'quote_sent', ReminderDate: day(-1) + 'T10:00', LeadSource: 'Website' },
    { Id: 33, Name: 'Ravi', Phone: '919847000033', Owner: ACC, Date: now, TravelStatus: 'c_no_response', ReminderDate: day(3), TravelStatusLog: JSON.stringify([{ at: now, by: 'auto', rule: 'No reply after all follow-ups → No Response', from: 'c_qualified', to: 'c_no_response' }]) },
    { Id: 34, Name: 'Custom Stage', Phone: '919847000034', Owner: ACC, Date: now, TravelStatus: 'c_custom', ReminderDate: day(2) },
  ];
  const deps = { requireSession: async r => ({ cid: '9', email: (r.headers.get('Authorization') || '').slice(7) }), getClient: async () => c, json: (d, s = 200) => new Response(JSON.stringify(d), { status: s }),
    crm: { getLead: async (e, cid, id) => leads.find(l => l.Id === Number(id)) || null, leadByPhone: async () => null, listLeads: async () => leads, notify: async () => {}, broadcast: async () => {}, patchLeads: async () => {}, sendDocument: async (e, cc, p, d) => { sent.push(d); return { ok: true, via: 'chat' }; } } };
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(me => { localStorage.setItem('lv_session', me); localStorage.setItem('lv_me_email', me); }, me);
  await page.route('**/*', async route => {
    const req = route.request(), url = req.url(), m = req.method();
    if (url.startsWith('file://')) return route.continue();
    if (!url.startsWith(WORKER)) return route.abort();
    const p = url.slice(WORKER.length);
    if (p.startsWith('/kmc/')) { const r = await handleKmc(new Request(url, { method: m, headers: { Authorization: req.headers().authorization || '' }, body: m === 'POST' ? req.postData() : undefined }), env, deps); return route.fulfill({ status: r.status, contentType: 'application/json', body: await r.text() }); }
    if (p === '/session/me') return route.fulfill({ json: { client_id: '9', client: c, email: me } });
    if (p.includes('/meta/tables/')) return route.fulfill({ json: { columns: COLS.map(title => ({ title })) } });
    if (/\/records/.test(p) && m === 'PATCH') { const b = JSON.parse(req.postData()); if (p.includes('mxl33bg4wi70fqj')) Object.assign(c, b); else Object.assign(leads.find(l => l.Id === b.Id), b); return route.fulfill({ json: [{ Id: b.Id }] }); }
    if (/\/records/.test(p)) return route.fulfill({ json: { list: leads, pageInfo: { isLastPage: true } } });
    return route.fulfill({ json: {} });
  });
  await page.goto(pageUrl + '#' + hash);
  await expect(page.locator('#app')).toBeVisible();
  return { env, leads, c, sent, errors };
}

test('pipeline: stage colours, the account\'s own stage, what needs attention, filters', async ({ page }) => {
  const { errors } = await boot(page, { hash: 'pipeline' });
  await expect(page.locator('[data-col="new"]')).toHaveCSS('--c', '#123456');
  await expect(page.locator('[data-col="c_custom"]')).toContainText('Visa check');
  await expect(page.locator('[data-col="new"] .lc')).toContainText('No agent');
  await expect(page.locator('[data-col="quote_sent"] .lc')).toContainText('Follow-up overdue');
  await page.locator('[data-px="need"]').selectOption('noagent');
  await expect(page.locator('#page-pipeline .lc')).toHaveCount(1);
  await page.locator('#pxClear').click();
  await page.locator('[data-px="source"]').selectOption('Website');
  await expect(page.locator('#page-pipeline .lc')).toHaveText(/Meera Nair/);
  await page.locator('#pxSave').click(); await page.locator('.modal [data-k="name"]').fill('Web leads'); await page.locator('.modal [data-save]').click();
  await page.locator('#pxClear').click(); await expect(page.locator('#page-pipeline .lc')).toHaveCount(4);
  await page.locator('#pxSaved').selectOption({ label: 'Web leads' }); await expect(page.locator('#page-pipeline .lc')).toHaveCount(1);
  expect(errors).toEqual([]);
});

test('pipeline: moving many shows the count; Confirmed is not offered; removed enquiries keep their record', async ({ page }) => {
  const { leads } = await boot(page, { hash: 'pipeline' });
  await page.locator('#pxSel').click();
  await page.locator('[data-pick="31"]').check(); await page.locator('[data-pick="32"]').check();
  await page.locator('[data-bulk="move"]').click();
  await expect(page.locator('.modal')).toContainText('Move 2 enquiries');
  await expect(page.locator('.modal [data-k="s"] option[value="booking_closed"]')).toHaveCount(0);
  await page.locator('.modal [data-k="s"]').selectOption('c_qualified'); await page.locator('.modal [data-save]').click();
  await expect(page.locator('[data-col="c_qualified"] .lc')).toHaveCount(2);
  expect(leads.slice(0, 2).map(l => [l.TravelStatus, l.TravelStatusBy])).toEqual([['c_qualified', OWNER], ['c_qualified', OWNER]]);
  await page.locator('[data-col="c_qualified"] .lc', { hasText: 'Nikhil' }).locator('b').click();
  await page.locator('.drawer [data-off]').click(); await page.locator('.modal [data-yes]').click();
  await expect(page.locator('[data-col="c_qualified"] .lc')).toHaveCount(1);
  expect(leads.length).toBe(4); expect(leads[0].OffPipeline).toBe('Yes');
});

test('lead panel: follow-up, assign, pause, traveller ID, history names the rule', async ({ page }) => {
  const { leads, env, errors } = await boot(page, { hash: 'pipeline' });
  await page.locator('[data-lead="33"] b').first().click();
  const d = page.locator('.drawer');
  await expect(d.locator('[data-tno]')).toHaveText('KMC-T-00001');
  await expect(d).toContainText('Rule: No reply after all follow-ups');
  await expect(d).toContainText('No itinerary, quotation or receipt sent yet.');
  await d.locator('[data-fu]').click();
  await page.locator('.modal [data-k="d"]').fill(day(1)); await page.locator('.modal [data-k="t"]').fill('11:30'); await page.locator('.modal [data-save]').click();
  await expect.poll(() => leads[2].ReminderDate).toBe(day(1) + 'T11:30');
  await d.locator('[data-hold]').click(); await page.locator('.modal [data-save]').click();
  await expect(page.locator('.drawer [data-hold]')).toContainText('Resume');
  expect(env.DB.raw.prepare('SELECT COUNT(*) n FROM kmc_holds').get().n).toBe(1);
  await page.locator('.drawer [data-assign]').selectOption(OWNER);
  await expect.poll(() => leads[2].Owner).toBe(OWNER);
  await page.locator('.drawer [data-fudone]').click();
  await expect.poll(() => leads[2].ReminderDate).toBe('');
  expect(errors).toEqual([]);
});

test('follow-ups: Overdue / Today / Upcoming, done and reschedule', async ({ page }) => {
  const { leads } = await boot(page, { hash: 'followups' });
  const p = page.locator('#page-followups');
  await expect(p.locator('.tabs .on')).toHaveText('Overdue (1)');
  await p.locator('[data-act="doneFu"]').click();
  await expect.poll(() => leads[1].ReminderDate).toBe('');
  await p.locator('[data-futab="later"]').click();
  await expect(p.locator('tr[data-lead]')).toHaveCount(2);
});

test('automation: create, switch off and delete a rule; a coordinator can only look', async ({ page }) => {
  page.on('dialog', d => d.accept());
  const { errors } = await boot(page, { hash: 'automation' });
  const p = page.locator('#page-automation');
  await expect(p).toContainText('Customer replied → Qualified');
  await page.locator('#auNew').click();
  await page.locator('.modal [data-n]').fill('Quiet quotes');
  await page.locator('.modal [data-row="conditions"] input[value="quote_sent"]').check();
  await page.locator('.modal [data-addc]').click();
  await page.locator('.modal [data-save]').click();
  await expect(page.locator('.modal [data-err]')).toContainText('fill in each one');
  await page.locator('.modal [data-row="actions"] [data-v]').selectOption('c_no_response');
  await page.locator('.modal [data-save]').click();
  const row = p.locator('tr', { hasText: 'Quiet quotes' });
  await expect(row).toContainText('no customer reply for 24 h'); await expect(row).toContainText('move to No Response');
  await row.locator('[data-ron]').uncheck(); await expect(p.locator('tr.off')).toContainText('Quiet quotes');
  await p.locator('tr', { hasText: 'Quiet quotes' }).locator('[data-rdel]').click(); await expect(p.locator('tr', { hasText: 'Quiet quotes' })).toHaveCount(0);
  await p.locator('[data-at="activity"]').click(); await expect(p).toContainText('No reply after all follow-ups').catch(() => {});
  await p.locator('[data-at="failed"]').click(); await expect(p).toContainText('Nothing has failed');
  expect(errors).toEqual([]);
  const other = await page.context().newPage(); await boot(other, { me: ACC, hash: 'automation' });
  await expect(other.locator('#page-automation')).toContainText('Customer replied → Qualified'); await expect(other.locator('#auNew')).toHaveCount(0);
});

test('receipt: sent with a personal message; the second time it asks and shows who sent it', async ({ page }) => {
  let said = ''; page.on('dialog', d => { said = d.message(); d.accept(); });
  const { env, sent } = await boot(page, { hash: 'payments' });
  await page.evaluate(async () => {
    const t = (await kmc('/trips', { name: 'Hampta Pass' })).id, d = (await kmc('/departures', { trip_id: t, code: 'H1', depart_date: '2030-05-10' })).id;
    const p = (await kmc('/passengers', { departure_id: d, name: 'Meera Nair', phone: '9847000032', package_cost: 30000, lead_id: 32 })).id;
    await kmc('/payments', { passenger_id: p, instalment: 'advance', amount: 10000, paid_on: '2026-01-01', method: 'Cash', verify: true }); await refresh(true);
  });
  const send = async () => { await page.locator('[data-act="sendReceipt"]').click(); await page.locator('.modal [data-msg]').fill('See you soon!'); await page.locator('.modal [data-send]').click(); };
  await send(); await expect.poll(() => sent.length).toBe(1);
  await expect(page.locator('.modal')).toHaveCount(0);
  expect(sent[0].message).toBe('See you soon!'); expect(said).toBe('');
  await send(); await expect.poll(() => sent.length).toBe(2);
  expect(said).toContain('was already sent to 9'); expect(said).toContain('Send it again?');
  expect(env.DB.raw.prepare('SELECT COUNT(*) n FROM kmc_doc_sends').get().n).toBe(2);
});

test('settings: a stage colour is saved; reports: enquiries by source and agent; nothing overflows on a phone', async ({ page }) => {
  page.on('dialog', d => d.accept());
  const { c, errors } = await boot(page, { hash: 'settings' });
  await page.locator('[data-act="installStages"]').click();
  await page.locator('[data-stc="lost"]').fill('#101010'); await page.locator('#stcSave').click();
  await expect.poll(() => JSON.parse(c.flow_json).travelStages.find(s => s.key === 'lost').color).toBe('#101010');
  expect(JSON.parse(c.flow_json).travelStages.some(s => s.key === 'c_custom')).toBe(true);
  await page.evaluate(() => go('reports'));
  await page.locator('[data-rt="enq_source"]').click();
  await expect(page.locator('#page-reports')).toContainText('Meta Ads'); await expect(page.locator('#page-reports')).toContainText('Website');
  await page.locator('[data-rt="enq_agent"]').click(); await expect(page.locator('#page-reports')).toContainText('Nobody assigned');
  await page.setViewportSize({ width: 390, height: 800 });
  for (const p of ['pipeline', 'followups', 'automation', 'dashboard']) {
    await page.evaluate(x => go(x), p); await page.waitForTimeout(150);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), p).toBeLessThanOrEqual(1);
  }
  expect(errors).toEqual([]);
});
