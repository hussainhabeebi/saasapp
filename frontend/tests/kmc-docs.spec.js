// 🏔️ KMC: passenger edit / delete in the ledger, message + PDF in one step (Trip Accounts, Inbox quotation),
// and the phone layout. The real Worker modules answer on in-memory SQLite.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sqliteD1 } from '../../cloudflare-worker/umrah-test-env.js';
import { handleKmc } from '../../cloudflare-worker/kmc-trips.js';
import { handleTravelAccounts } from '../../cloudflare-worker/travel-accounts-routes.js';

const file = p => 'file://' + path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', p);
const WORKER = 'https://leadvyne-api-proxy.leadvyne.workers.dev', OWNER = 'owner@kmc.example';
const day = n => { const d = new Date(); d.setDate(d.getDate() + n); return new Date(d - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10); };
const PHONE = { width: 390, height: 844 };
const noSideways = page => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

async function server(page, { leads = [] } = {}) {
  const env = { DB: sqliteD1() }, sent = [], filed = [], patches = [], chat = [];
  const c = { Id: 9, client_name: 'KMC', business_name: 'KMC', industry: 'travel', ta_enabled: 'Yes', deal_currency: 'INR', currency: 'INR', authentik_email: OWNER, custom_dashboard: 'kmc', team_permissions: '{}',
    ta_table_ids: JSON.stringify({ bookings: 'tb', cases: 'cs' }) };
  const lead = { Id: 2, Name: 'Asha Menon', Phone: '919800000002', InboxId: '9' };
  const trips = [{ Id: 11, client_name: 'Asha Menon', client_phone: '919800000002', package_name: 'Hampta Pass', departure_date: day(20), status: 'confirmed', pax: 2, sell_price: 40000, cost_price: 20000, currency: 'INR' }];
  const crm = { getLead: async (e, cid, id) => Number(id) === 2 ? lead : null, leadByPhone: async (e, cid, p) => String(p).endsWith('9800000002') ? lead : null, listLeads: async () => [lead], packages: async () => [{ name: 'Hampta Pass 5D', price: 9000, cur: 'INR' }], broadcast: async () => {},
    patchLeads: async (e, rows) => { patches.push(rows); Object.assign(lead, rows[0]); }, fileTrip: async (e, cc, r) => { filed.push(r); return true; }, chatEvent: async (e, cc, l, t) => { chat.push({ id: 90 + chat.length, role: 'system', kind: 'event', content: t, ts: new Date().toISOString() }); },
    sendDocument: async (e, cc, p, d) => { chat.push({ id: 90 + chat.length, role: 'assistant', content: d.message, ts: new Date().toISOString(), sender_type: 'agent', attachment: { kind: 'document', type: 'application/pdf', name: d.name, url: WORKER + '/inv/x' } }); sent.push({ message: d.message, phone: d.phone, kind: d.kind, pdf: Buffer.from(d.bytes).toString('latin1') }); return { ok: true, via: 'chat', url: WORKER + '/inv/x' }; } };
  const deps = { requireSession: async () => ({ cid: '9', email: OWNER }), getClient: async () => c, json: (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'Content-Type': 'application/json' } }), crm, kmc: crm,
    nccLatest: async (e, cid, prefix) => prefix.includes('/tb/') ? { text: JSON.stringify({ list: trips }) } : null };
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(me => { localStorage.setItem('lv_session', me); localStorage.setItem('lv_me_email', me); }, OWNER);
  const at = new Date().toISOString();
  const row = { lead_id: 2, client_id: 9, channel: 'whatsapp', name: 'Asha Menon', phone: lead.Phone, conv_id: '502', inbox_id: '9', status: 'open', handover: 'No', assignee_email: '', priority: 0, labels: '', labels_key: ',', pinned: 0, unread_count: 0,
    last_read_at: at, last_message_id: 2, last_message_at: at, last_message_preview: 'hi', last_message_dir: 'in', last_sender: 'customer', last_customer_at: at, synced: 1, updated_at: at };
  await page.route('**/*', async route => {
    const req = route.request(), u = new URL(req.url()), p = u.pathname, m = req.method();
    if (u.protocol === 'file:') return route.continue();
    if (u.hostname === 'kmc.test') return route.fulfill({ path: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '.' + p) }).catch(() => route.abort());   // one origin for a page and the Inbox inside it
    if (!u.href.startsWith(WORKER)) return route.abort();
    if (p.startsWith('/kmc/') || p.startsWith('/travel-acc/')) {
      const r = await (p.startsWith('/kmc/') ? handleKmc : handleTravelAccounts)(new Request(u.href, { method: m, headers: { Authorization: 'Bearer x' }, body: m === 'GET' ? undefined : req.postDataBuffer() }), env, deps);
      return route.fulfill({ status: r.status, headers: Object.fromEntries(r.headers), body: Buffer.from(await r.arrayBuffer()) });
    }
    if (p === '/session/me') return route.fulfill({ json: { client_id: '9', client: c, email: OWNER } });
    if (p.endsWith('/chats/v2/bootstrap')) return route.fulfill({ json: { version: 'v1', me: { email: OWNER, staff: false }, agents: [], labels: [], inboxes: [], canned: [], settings: {}, views: [], macros: [] } });
    if (p.endsWith('/chats/v2/counts')) return route.fulfill({ json: { all: 1, unread: 0, unread_by_channel: { whatsapp: 0, instagram: 0 } } });
    if (p.endsWith('/chats/v2/list')) return route.fulfill({ json: { rows: u.searchParams.get('updated_since') !== null ? [] : [row], cursor: null } });
    if (p.endsWith('/chats/v2/thread')) return route.fulfill({ json: { messages: [{ id: 1, role: 'user', content: 'Hi', ts: at }, ...chat], has_more: false, conversation: row } });
    if (p.endsWith('/tables/tb/records')) { if (m === 'POST') { filed.push(req.postDataJSON()); return route.fulfill({ json: { Id: 99 } }); } return route.fulfill({ json: { list: trips } }); }
    if (p.includes('/meta/tables/')) return route.fulfill({ json: { columns: ['Id', 'Name', 'Phone', 'TravelStatus', 'TravelStatusAt', 'TravelStatusBy', 'TravelStatusLog', 'TravelFollowUpAt', 'TravelLostReason'].map(title => ({ title })) } });
    if (/\/records/.test(p)) { if (m === 'PATCH') patches.push(req.postDataJSON()); return route.fulfill({ json: { list: leads, pageInfo: { isLastPage: true } } }); }
    return route.fulfill({ json: {} });
  });
  return { env, sent, filed, patches, errors };
}
async function ledger(page) {
  const s = await server(page);
  await page.goto(file('kmc.html') + '?app=1#ledger'); await expect(page.locator('#app')).toBeVisible();
  await page.evaluate(async ([dep, paid]) => {
    const t = await kmc('/trips', { name: 'Everest Base Camp' }), d = await kmc('/departures', { trip_id: t.id, code: 'EBC-01', depart_date: dep });
    const a = await kmc('/passengers', { departure_id: d.id, name: 'Haroon', phone: '919800000009', package_cost: 20000 }); await kmc('/passengers', { departure_id: d.id, name: 'Ayisha', phone: '919800000008', package_cost: 20000 });
    await kmc('/payments', { passenger_id: a.id, instalment: 'advance', amount: 5000, paid_on: paid, method: 'Cash', verify: true }); await loadKmc(); render();
  }, [day(30), day(0)]);
  return s;
}

test('ledger: edit shows everywhere, delete removes, a paid passenger is not deletable', async ({ page }) => {
  const { errors } = await ledger(page);
  const row = n => page.locator('#page-ledger tbody tr', { hasText: n });
  await row('Haroon').getByRole('button', { name: 'Edit Haroon' }).click();
  await page.locator('.modal [data-k="name"]').fill('Haroon Rasheed'); await page.locator('.modal [data-k="package_cost"]').fill('25000'); await page.locator('.modal [data-save]').click();
  await expect(row('Haroon Rasheed')).toContainText('25,000'); await expect(page.locator('#page-ledger tfoot')).toContainText('45,000');
  await page.evaluate(() => go('payments')); await expect(page.locator('#page-payments')).toContainText('Haroon Rasheed');
  await page.evaluate(() => go('ledger'));
  await row('Haroon Rasheed').getByRole('button', { name: /^Delete/ }).click();
  await expect(page.locator('.modal')).toContainText('has payments'); await expect(page.locator('.modal [data-cancel]')).toBeVisible(); await page.locator('.modal .btn[data-close]').click();
  await row('Ayisha').getByRole('button', { name: /^Delete/ }).click(); await page.locator('.modal [data-del]').click();
  await expect(row('Ayisha')).toHaveCount(0); await expect(page.locator('#page-ledger')).toContainText('1 passenger');
  expect(errors).toEqual([]);
});

test('phone: rows are cards with their buttons, filters fold, nothing runs off the side', async ({ page }) => {
  await page.setViewportSize(PHONE); const { errors } = await ledger(page);
  const card = page.locator('#page-ledger tbody tr', { hasText: 'Haroon' });
  await expect(card).toHaveCSS('display', 'grid'); await expect(card.getByRole('button', { name: 'Edit Haroon' })).toBeInViewport();
  const trip = page.locator('#page-ledger [data-f="trip"]'); await expect(trip).toBeHidden(); await expect(page.locator('#page-ledger [data-f="q"]')).toBeVisible();
  await page.locator('#page-ledger [data-fold]').click(); await expect(trip).toBeVisible(); await trip.selectOption({ index: 1 });
  await expect(page.locator('#page-ledger [data-fold]')).toContainText('1 on'); await expect(trip).toBeVisible();
  for (const p of ['dashboard', 'pipeline', 'ledger', 'payments', 'trips', 'followups', 'expenses', 'reports', 'settings']) { await page.evaluate(x => go(x), p); expect(await noSideways(page), p).toBe(true); }
  expect(errors).toEqual([]);
});

test('Trip Accounts on a phone: one main button, then message and PDF in one send', async ({ page }) => {
  await page.setViewportSize(PHONE); const { sent, errors } = await server(page);
  await page.goto(file('travel-accounts.html') + '?client=9&token=x&embed=1', { waitUntil: 'domcontentloaded' });
  await page.click('#tabs >> text=Trips'); await page.locator('#tripsTable tbody tr', { hasText: 'Asha' }).click(); await page.click('text=Use the quoted prices');
  await expect(page.locator('#modal .mf button:visible')).toHaveText([/Send invoice \+ message/, /Remind balance/]);
  await page.locator('#modal .more summary').click(); await expect(page.locator('#modal .more button', { hasText: 'Close trip' })).toBeInViewport(); await page.locator('#modal .more summary').click();
  await page.locator('#modal .main').click();
  const kd = page.getByRole('dialog', { name: /Send Invoice/ }); await expect(kd).toContainText('Asha Menon'); expect(await noSideways(page)).toBe(true);
  await kd.locator('textarea').fill('Dear Asha, your invoice is attached.'); await kd.getByRole('button', { name: 'Send message + PDF' }).click();
  await expect(kd).toHaveCount(0); expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({ message: 'Dear Asha, your invoice is attached.', kind: 'invoice' }); expect(sent[0].pdf).toContain('Hampta Pass');
  // The same invoice again: asked first; "no" sends nothing.
  page.once('dialog', d => d.dismiss()); await page.locator('#modal .main').click(); await kd.getByRole('button', { name: 'Send message + PDF' }).click();
  await expect(kd.getByRole('alert')).toContainText('Not sent again'); expect(sent).toHaveLength(1); expect(errors).toEqual([]);
});

for (const [where, skin, size] of [['phone app', 'm', PHONE], ['desktop', 'travel', { width: 1280, height: 800 }], ['full-screen inbox', '', { width: 1280, height: 800 }]]) test(`Inbox (${where}): pick a package, preview, send once; chat, trip and stage follow`, async ({ page }) => {
  await page.setViewportSize(size); const { sent, filed, patches, errors } = await server(page);
  await page.goto(file('chats.html') + `?client=9&token=t${skin ? '&skin=' + skin : ''}`, { waitUntil: 'domcontentloaded' });
  await page.locator('#list .contact', { hasText: 'Asha' }).click(); await page.locator('#attachBtn').click(); await page.locator('#kmcQuoteBtn').click();
  const kd = page.getByRole('dialog', { name: 'Send a quotation' }), sendBtn = kd.getByRole('button', { name: 'Send message + PDF' });
  await kd.locator('.q-dest').fill('Everest Base Camp'); await kd.locator('.q-rate').fill('');
  await sendBtn.click(); await expect(kd.getByRole('alert')).not.toBeEmpty(); expect(sent).toHaveLength(0);
  // A package fills the form; its price is the rate per person, times the travellers.
  await kd.locator('.q-pick').selectOption({ label: 'Hampta Pass 5D · ₹9,000 per person' }); await kd.locator('.q-pax').fill('2');
  await expect(kd.locator('.q-rate')).toHaveValue('9000'); await expect(kd.locator('.q-total')).toContainText('₹18,000'); await kd.locator('.q-rate').fill('8500'); await kd.locator('.q-inc').fill('Permits, guide');
  await expect(kd.locator('[data-kd-msg]')).toHaveValue(/Hampta Pass 5D[\s\S]*₹17,000[\s\S]*Permits, guide/);
  // The page itself, inside the sheet.
  await kd.getByRole('button', { name: 'Preview' }).click(); const img = kd.getByRole('img', { name: /preview/ });
  await expect.poll(() => img.evaluate(i => i.naturalWidth)).toBeGreaterThan(0); expect(decodeURIComponent(await img.getAttribute('src'))).toContain('Rs. 17,000'); expect(sent).toHaveLength(0);
  if (process.env.QUOTE_SHOT) { await page.screenshot({ path: `${process.env.QUOTE_SHOT}-${skin || 'full'}-preview.png` }); }
  await page.keyboard.press('Escape'); await expect(img).toHaveCount(0); expect(await noSideways(page)).toBe(true);
  if (process.env.QUOTE_SHOT) { await page.screenshot({ path: `${process.env.QUOTE_SHOT}-${skin || 'full'}-form.png` }); }
  await kd.getByRole('button', { name: 'Preview' }).click(); await expect(img).toBeVisible(); await sendBtn.last().click(); await expect(kd).toHaveCount(0);
  expect(sent).toHaveLength(1); expect(sent[0].message).toContain('Hampta Pass 5D'); expect(sent[0].pdf).toContain('Rs. 17,000');
  await expect(page.locator('#thread .bubble.out')).toHaveCount(1); await expect(page.locator('#thread .bubble.out a[href*="/inv/x"], #thread .bubble.out [onclick*="/inv/x"]').first()).toBeVisible();
  await expect(page.locator('#thread')).toContainText('Quotation KMC-Q-00001 sent');
  expect(filed).toHaveLength(1); expect(filed[0]).toMatchObject({ package_name: 'Hampta Pass 5D', sell_price: 17000, status: 'quoted', lead_id: '2' });
  expect(patches.flat().filter(p => p.TravelStatus === 'quote_sent')).toHaveLength(1);
  if (process.env.QUOTE_SHOT) { await page.screenshot({ path: `${process.env.QUOTE_SHOT}-${skin || 'full'}-sent.png` }); }
  // Next time it is there to pick; the same one again asks first.
  await page.locator('#attachBtn').click(); await page.locator('#kmcQuoteBtn').click(); await kd.locator('.q-pick').selectOption({ index: 1 }); await expect(kd.locator('.q-rate')).toHaveValue('8500'); await expect(kd.locator('.q-total')).toHaveText('2 travellers × ₹8,500 = ₹17,000');
  page.once('dialog', d => d.dismiss()); await sendBtn.click(); await expect(kd.getByRole('alert')).toContainText('Not sent again'); expect(sent).toHaveLength(1);
  expect(errors).toEqual([]);
});

test('Home: upcoming trips with their money, a payment added and corrected without leaving the page', async ({ page }) => {
  const { errors } = await ledger(page); await page.evaluate(() => go('dashboard'));
  const trip = page.locator('#homeTrips tbody tr'); await expect(trip).toHaveCount(1);
  for (const x of ['Everest Base Camp', 'EBC-01', 'in 30 days', '₹5,000', '₹35,000']) await expect(trip).toContainText(x);
  await expect(page.locator('#homeDesk tbody tr')).toHaveCount(2);
  await page.locator('#hdQ').pressSequentially('ayi'); const row = page.locator('#homeDesk tbody tr'); await expect(row).toHaveCount(1); await expect(row).toContainText('Ayisha');
  await page.evaluate(() => render()); await expect(page.locator('#hdQ')).toBeFocused(); await expect(page.locator('#hdQ')).toHaveValue('ayi');   // the 90-second refresh
  await row.getByRole('button', { name: /Add payment/ }).click();
  await page.locator('.modal [data-k="amount"]').fill('8000'); await page.locator('.modal [data-k="method"]').selectOption('Cash'); await page.locator('.modal [data-k="verify"]').check(); await page.locator('.modal [data-save]').click();
  await page.locator('.modal [data-print]').waitFor(); await page.locator('.modal [data-close]').first().click();
  await expect(page.locator('.toast.warn')).toContainText('Not added to Trip Accounts');
  await expect(trip).toContainText('₹13,000'); await expect(trip).toContainText('₹27,000'); await expect(row).toContainText('₹12,000');
  await row.getByRole('button', { name: /Update/ }).click(); await page.locator('.modal [data-k="amount"]').fill('9000'); await page.locator('.modal [data-save]').click();
  await expect(page.locator('.modal [data-err]')).toContainText('reason'); await page.locator('.modal [data-k="reason"]').fill('Typed wrongly'); await page.locator('.modal [data-save]').click();
  await expect(page.locator('.modal')).toContainText('KMC-R-00003'); await page.locator('.modal [data-close]').first().click();
  await expect(trip).toContainText('₹14,000'); await expect(trip).toContainText('₹26,000');
  await page.evaluate(() => go('ledger')); await expect(page.locator('#page-ledger tbody tr', { hasText: 'Ayisha' })).toContainText('₹11,000');
  await page.evaluate(() => { reportTab = 'batches'; go('reports'); }); await expect(page.locator('#page-reports tbody tr', { hasText: 'EBC-01' })).toContainText('₹14,000');
  expect(errors).toEqual([]);
});

test('Home: trip details and its passengers open in one click; quick actions; phone width', async ({ page }) => {
  await page.setViewportSize(PHONE); const { errors } = await ledger(page); await page.evaluate(() => go('dashboard'));
  const shut = () => page.evaluate(() => closeOverlays());
  await page.locator('#homeTrips').getByRole('button', { name: /View/ }).click(); await expect(page.locator('.drawer')).toContainText('Haroon'); await shut();
  await page.locator('#homeTrips').getByRole('button', { name: /Payments/ }).click(); await expect(page.locator('#hdDep')).not.toHaveValue(''); await expect(page.locator('#homeDesk tbody tr')).toHaveCount(2);
  await page.getByRole('button', { name: /Pending balances/ }).click(); await expect(page.locator('#hdDep')).toHaveValue('');
  await page.getByRole('button', { name: /Update a payment/ }).click(); await page.locator('.modal [data-q]').fill('haroon'); await page.locator('.modal [data-act="editPay"]').click();
  await expect(page.locator('.modal [data-k="amount"]')).toHaveValue('5000'); await shut();
  expect(await noSideways(page)).toBe(true);
  // The phone app's shortcuts land on the job itself.
  await page.goto(file('kmc.html') + '?app=1&n=1#dep-1'); await expect(page.locator('.drawer')).toContainText('Ayisha');
  await page.goto(file('kmc.html') + '?app=1&n=2#do-pay'); await expect(page.locator('.modal')).toContainText('Record payment');
  expect(errors).toEqual([]);
});

test('Home for a coordinator: their trips and payment status, no amounts or payment buttons', async ({ page }) => {
  await ledger(page);
  await page.evaluate(() => { K.can = {}; K.totals.departures = { 1: { passengers: 2, paid: 0, part: 1, unpaid: 1 } }; go('dashboard'); });
  await expect(page.locator('#homeTrips tbody tr')).toContainText('1 part · 1 not paid'); await expect(page.locator('#homeTrips')).not.toContainText('₹');
  await expect(page.locator('#homeDesk')).toHaveCount(0); await expect(page.locator('#page-dashboard [data-act="newPay"], #page-dashboard [data-act="updPay"]')).toHaveCount(0);
});

test('Inbox quotation: additional charges in the sheet, the message, the PDF and the trip; the last one opens with them', async ({ page }) => {
  const { sent, filed, errors } = await server(page); await page.setViewportSize(PHONE);
  await page.goto(file('chats.html') + '?client=9&token=t&skin=m', { waitUntil: 'domcontentloaded' }); await page.waitForFunction(() => window.lvKmcQuote && window.KmcDocs);
  await page.locator('#list .contact', { hasText: 'Asha' }).click();
  await page.waitForFunction(() => typeof current !== 'undefined' && current); await page.evaluate(() => { window.lvKmcQuoteStart = () => ({ dest: 'Rajasthan 6D', price: 20000, cur: 'INR' }); lvKmcQuote(); });
  const kd = page.getByRole('dialog', { name: 'Send a quotation' }), send = kd.getByRole('button', { name: 'Send message + PDF' });
  for (const [i, [n, k, m]] of [['First-class train upgrade', 'add', 2000], ['Pichola boat ride', 'add', 500], ['One-way flight only', 'deduct', 3000]].entries()) {
    await kd.getByRole('button', { name: 'Add charge' }).click(); const r = kd.locator('.kc-r').nth(i); await r.locator('.kc-n').fill(n); await r.locator('.kc-k').selectOption(k); await r.locator('.kc-m').fill(String(m)); }
  await expect(kd.locator('.kc-s')).toHaveText('Package price INR 20,000 → Final total INR 19,500'); expect(await kd.locator('.kd-b').evaluate(e => e.scrollWidth <= e.clientWidth)).toBe(true);
  await expect(kd.locator('[data-kd-msg]')).toHaveValue(/Package price: ₹20,000\n\+ First-class train upgrade: ₹2,000[\s\S]*Final total: \*₹19,500\*/);
  await kd.locator('.kc-m').first().fill(''); await send.click(); await expect(kd.locator('.kd-e')).toContainText('Add the amount for "First-class train upgrade"'); expect(sent).toHaveLength(0);
  await kd.locator('.kc-m').first().fill('2000'); await send.click(); await expect(kd).toHaveCount(0);
  expect(sent[0].pdf).toMatch(/Rs\. 20,000[\s\S]*First-class train upgrade[\s\S]*Rs\. 19,500/); expect(filed[0].sell_price).toBe(19500);
  // The trip now says 19,500: the sheet opens the sent quotation instead of taking that as the package price.
  await page.evaluate(() => { window.lvKmcQuoteStart = () => ({ dest: 'Rajasthan 6D', price: 19500, cur: 'INR' }); lvKmcQuote(); });
  await expect(kd.locator('.kc-r')).toHaveCount(3); await expect(kd.locator('.q-rate')).toHaveValue('20000'); await kd.locator('.kc-x').nth(2).click(); await expect(kd.locator('.kc-s')).toContainText('22,500');
  expect(errors).toEqual([]);
});

test('Inbox quotation for 8: rate per person × travellers, in the sheet, the message, the PDF and the trip; an old total is pointed out', async ({ page }) => {
  const { sent, filed, errors } = await server(page); await page.setViewportSize(PHONE);
  await page.goto(file('chats.html') + '?client=9&token=t&skin=m', { waitUntil: 'domcontentloaded' }); await page.waitForFunction(() => window.lvKmcQuote && window.KmcDocs);
  await page.locator('#list .contact', { hasText: 'Asha' }).click(); await page.waitForFunction(() => typeof current !== 'undefined' && current);
  // The trip filed by the old sheet: 25,000 typed for each person was kept as the total for 8.
  await page.evaluate(() => { window.lvKmcQuoteStart = () => ({ dest: 'Kashmir Tulip bloom', pax: 8, price: 25000, cur: 'INR' }); lvKmcQuote(); });
  const kd = page.getByRole('dialog', { name: 'Send a quotation' }), total = kd.locator('.q-total');
  await expect(total).toContainText('8 travellers × ₹3,125 = ₹25,000'); await expect(total).toContainText('earlier total of ₹25,000 for 8');
  await kd.getByLabel('Rate per person').fill('25000'); await expect(total).toHaveText('8 travellers × ₹25,000 = ₹2,00,000');
  await expect(kd.locator('[data-kd-msg]')).toHaveValue(/Total: \*₹2,00,000\* \(8 × ₹25,000 per person\)/);
  await kd.getByLabel('Travellers').fill('10'); await expect(total).toHaveText('10 travellers × ₹25,000 = ₹2,50,000'); await kd.getByLabel('Travellers').fill('8');
  await kd.getByRole('button', { name: 'Send message + PDF' }).click(); await expect(kd).toHaveCount(0);
  expect(sent[0].pdf).toMatch(/Rate per person[\s\S]*Rs\. 25,000[\s\S]*Total price for 8 travellers[\s\S]*Rs\. 2,00,000/); expect(filed[0].sell_price).toBe(200000); expect(filed[0].pax).toBe(8);
  await page.evaluate(() => { window.lvKmcQuoteStart = () => ({ dest: 'Kashmir Tulip bloom', pax: 8, price: 200000, cur: 'INR' }); lvKmcQuote(); });
  await expect(kd.locator('.q-rate')).toHaveValue('25000'); await expect(total).toHaveText('8 travellers × ₹25,000 = ₹2,00,000'); expect(errors).toEqual([]);
});

for (const where of ['inside the KMC page', 'full-screen Inbox', 'phone app']) test(`Book a trip from a chat (${where}): the customer is filled in, the booking stays with the enquiry`, async ({ page }) => {
  await page.setViewportSize(where === 'phone app' ? PHONE : { width: 1280, height: 850 }); const { errors } = await server(page, { leads: [{ Id: 2, Name: 'Asha Menon', Phone: '919800000002', Email: 'asha@example.com', Date: new Date().toISOString() }] });
  await page.route('https://kmc.test/m.html', r => r.fulfill({ contentType: 'text/html', body: '<iframe style="position:fixed;inset:0;width:100%;height:100%;border:0" src="chats.html?client=9&token=t&embed=1&skin=m"></iframe>' }));   // the app's own frame, without the app
  await page.goto('https://kmc.test/' + { 'inside the KMC page': 'kmc.html#inbox', 'full-screen Inbox': 'chats.html?client=9&token=t', 'phone app': 'm.html' }[where]);
  await page.evaluate(async ([w, dep]) => { const post = (p, b) => fetch(w + '/kmc' + p, { method: 'POST', body: JSON.stringify(b) }).then(r => r.json()); const t = await post('/trips', { name: 'Kashmir' }); await post('/departures', { trip_id: t.id, code: 'KASH-01', depart_date: dep, capacity: 10 }); if (window.loadKmc) await loadKmc(); }, [WORKER, day(40)]);
  const chat = where === 'full-screen Inbox' ? page : page.frameLocator('iframe').first(); await chat.locator('#list .contact', { hasText: 'Asha' }).click();
  await chat.locator('#attachBtn').click(); await chat.locator('#kmcBookBtn').click();
  const m = page.locator('.modal'), F = k => m.locator(`[data-k="${k}"]`); await expect(m).toContainText('Book Asha Menon'); expect(new URL(page.url()).pathname).toBe('/kmc.html'); expect(page.url()).not.toContain('book=');
  await m.getByRole('button', { name: 'Group or family' }).click(); await expect(F('name')).toHaveValue('Asha Menon'); await expect(F('phone')).toHaveValue('919800000002'); await expect(F('email')).toHaveValue('asha@example.com');
  await F('departure_id').selectOption({ index: 1 }); await F('adults').fill('2'); await F('rate').fill('27500'); await F('children').fill('1'); await F('child_rate').fill('15000'); expect(await noSideways(page)).toBe(true);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/book-${where.split(' ')[0]}.png` }); await m.locator('[data-save]').click();
  await expect(page.locator('.drawer')).toContainText('2 adults, 1 child'); expect(await page.evaluate(() => [K.passengers[0].lead_id, K.groups[0].money.package_total])).toEqual([2, 70000]);
  await page.locator('.drawer [data-close]').first().click(); await expect(page.locator('#frames iframe.on')).toBeVisible(); if (where === 'phone app') await expect(page.locator('.app-back')).toHaveAttribute('href', 'm.html#chats'); expect(errors).toEqual([]);
});
