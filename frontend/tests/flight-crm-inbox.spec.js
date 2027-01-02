// Flight Lead CRM: what the bot reads in the chat fills the enquiry by itself (category, Travel From /
// To, date, quoted amount, status), personal & staff numbers stay out, and the Inbox inside the CRM
// (chats.html?skin=travel&fcwa=1, WhatsApp look) shows, filters and edits the same enquiry.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const pageUrl = 'file://' + path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../flight-crm.html');
const WORKER = 'https://leadvyne-api-proxy.leadvyne.workers.dev';
const OWNER = 'owner@zamra.example', STAFF = 'staff1@zamra.example';
const ago = m => new Date(Date.now() - m * 60000).toISOString();
const plus = n => { const d = new Date(); d.setDate(d.getDate() + n); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
const trip = (route, depart, ret = '') => JSON.stringify([{ id: 'a1', route, depart, ret, note: '', auto: true }]);
const DEP = plus(20);

const LEADS = () => [
  { Id: 1, Name: 'Mohammed Ashraf', Phone: '919800000001', Owner: STAFF, InboxId: '11', Date: ago(90), LastMsgAt: ago(2), LastCustomerMsgAt: ago(2), TravelRoute: 'Calicut → Jeddah', TravelRouteBy: 'auto', TravelTrips: trip('Calicut → Jeddah', DEP), NextTravelDate: DEP, EnquiryType: 'Air Ticket' },
  { Id: 2, Name: 'Fathima Beevi', Phone: '919800000002', InboxId: '12', Date: ago(300), LastMsgAt: ago(9), LastCustomerMsgAt: ago(9), TravelRoute: 'Kochi → Dubai', TravelRouteBy: 'auto', TravelTrips: trip('Kochi → Dubai', plus(9)), EnquiryType: 'Air Ticket', FcFares: JSON.stringify([{ at: ago(30), amount: 21000 }, { at: ago(20), amount: 18500 }]) },
  { Id: 3, Name: 'Rashid K', Phone: '919800000003', InboxId: '11', Date: ago(900), LastMsgAt: ago(60), Destination: 'Doha', EnquiryType: 'Visa', Stage: 'won' },
  { Id: 4, Name: 'Salim Driver', Phone: '919800000004', InboxId: '11', Date: ago(50), LastMsgAt: ago(4), Tags: 'Personal' },
  { Id: 5, Name: 'Office Riyadh', Phone: '966500000005', InboxId: '12', Date: ago(50), LastMsgAt: ago(5) },
  { Id: 6, Name: 'Nisha', Phone: '919800000006', InboxId: '12', Date: ago(40), LastMsgAt: ago(12), LastCustomerMsgAt: ago(12) },
];
const TEXT = { 1: 'Calicut to Jeddah, January 9', 2: 'Ok, please book the lowest one', 3: 'Thank you', 4: 'Reached airport', 5: 'Send the list', 6: 'Hi' };

async function boot(page, { config = {} } = {}) {
  const calls = [], leads = LEADS(), cols = new Set(Object.keys(Object.assign({}, ...leads)));
  await page.addInitScript(me => { localStorage.setItem('lv_session', 't'); localStorage.setItem('lv_me_email', me); }, OWNER);
  const client = { Id: 7, client_name: 'Zamra Travels', business_name: 'Zamra Travels', industry: 'travel', authentik_email: OWNER, ta_enabled: 'Yes', team_emails: STAFF, team_names: JSON.stringify({ [STAFF]: 'Staff 1' }), team_permissions: '{}', custom_dashboard: 'flight-crm',
    ta_table_ids: JSON.stringify({ bookings: 'bk', cases: 'cs' }), flight_crm_config: JSON.stringify({ excluded: [{ phone: '+966 50 000 0005', name: 'Riyadh office' }], ...config }) };
  await page.route('**/*', async route => {
    const req = route.request(), url = req.url(), m = req.method();
    if (url.startsWith('file://')) return route.continue();
    if (!url.startsWith(WORKER)) return route.abort();
    const p = url.slice(WORKER.length), body = req.postData() ? JSON.parse(req.postData()) : null;
    calls.push({ m, p, body });
    if (p === '/session/me' || p.startsWith('/session/me?')) return route.fulfill({ json: { client_id: '7', client, email: OWNER } });
    if (p.startsWith('/travel-crm/numbers')) return route.fulfill({ json: { ok: true, numbers: [{ inbox_id: '11', name: 'Calicut', phone: '919000000011' }, { inbox_id: '12', name: 'Kochi', phone: '919000000012' }] } });
    if (p.startsWith('/channels/inbox-assignments')) return route.fulfill({ json: { ok: true, assignments: [] } });
    if (p.startsWith('/chats/v2/bootstrap')) return route.fulfill({ json: { version: 'v1', me: { email: OWNER, staff: false }, agents: [], labels: [], inboxes: [{ id: 11, name: 'Calicut' }, { id: 12, name: 'Kochi' }], canned: [], settings: {}, views: [], macros: [] } });
    if (p.startsWith('/chats/v2/counts')) return route.fulfill({ json: { all: 6, unread: 1, unread_by_channel: { whatsapp: 1, instagram: 0 } , by_stage: { new: { whatsapp: 212 }, 'first call': { whatsapp: 4 }, qualified: { whatsapp: 3 }, proposal: { whatsapp: 2 }, negotiation: { whatsapp: 2 }, won: { whatsapp: 1 }, lost: { whatsapp: 1 } } } });
    if (p.startsWith('/chats/v2/list')) return route.fulfill({ json: { rows: /updated_since=/.test(p) ? [] : leads.map(l => ({ lead_id: l.Id, client_id: 7, channel: 'whatsapp', name: l.Name, phone: l.Phone, conv_id: String(500 + l.Id), inbox_id: l.InboxId, status: 'open', handover: 'No', assignee_email: '', priority: 0, labels: '', labels_key: ',', pinned: 0, unread_count: l.Id === 1 ? 2 : 0, last_read_at: ago(9999), last_message_id: l.Id, last_message_at: l.LastMsgAt, last_message_preview: TEXT[l.Id], last_message_dir: 'in', last_sender: 'customer', last_customer_at: l.LastMsgAt, synced: 1, updated_at: ago(60), extra: '' })), cursor: null } });
    if (p.startsWith('/chats/v2/thread')) return route.fulfill({ json: { messages: [
      { id: 1, role: 'user', content: 'Assalamu alaikum', ts: ago(12) }, { id: 2, role: 'assistant', content: 'Wa alaikum salam! Where would you like to travel?', ts: ago(11) }, { id: 3, role: 'user', content: 'Calicut to Jeddah, January 9', ts: ago(2) }], has_more: false } });
    if (p.endsWith('/tables/cs/records') || /\/tables\/cs\/records/.test(p)) return route.fulfill({ json: { list: [{ Id: 5, client_phone: '919800000002', type: 'Dubai visa', status: 'Submitted' }] } });
    if (/\/tables\/bk\/records/.test(p)) return route.fulfill({ json: { list: [] } });
    if (p.startsWith('/nocodb/api/v2/meta/tables/')) { if (m === 'POST') { cols.add(body.title); return route.fulfill({ json: {} }); } return route.fulfill({ json: { columns: [...cols].map(title => ({ title })) } }); }
    const one = /\/nocodb\/api\/v2\/tables\/[^/]+\/records\/(\d+)/.exec(p);
    if (one) return route.fulfill({ json: leads.find(l => String(l.Id) === one[1]) || {} });
    if (p.startsWith('/nocodb/api/v2/tables/')) {
      if (m === 'PATCH') { const l = leads.find(x => x.Id === body.Id); if (l) Object.assign(l, body); return route.fulfill({ json: { Id: body.Id } }); }
      return route.fulfill({ json: { list: leads, pageInfo: { isLastPage: true } } });
    }
    return route.fulfill({ json: {} });
  });
  await page.goto(pageUrl);
  await page.waitForFunction(() => leads.length > 0);
  return { calls, leads, saved: id => JSON.parse(leads.find(l => l.Id === id).FcEnquiries || '[]').pop() };
}
async function inbox(page) {
  await page.click('#sideNav [data-page="inbox"]');
  const f = page.frameLocator('#frames iframe.on');
  await expect(f.locator('.contact .fc-ls').first()).toBeVisible();
  return f;
}
const row = (f, name) => f.locator('.contact', { hasText: name });

test.use({ viewport: { width: 1440, height: 900 } });

test('the chat fills the enquiry: category, Travel From / To, date, lowest fare and status', async ({ page }) => {
  await boot(page);
  await page.click('#sideNav [data-page="leads"]');
  await page.evaluate(() => openLead(1));
  await expect(page.locator('#dFrom')).toHaveValue('Calicut');
  await expect(page.locator('#dTo')).toHaveValue('Jeddah');
  await expect(page.locator('#dDepart')).toHaveValue(DEP);
  await expect(page.locator('#dCat')).toHaveValue('Air Ticket');
  await expect(page.locator('#dSector .active')).toHaveAttribute('data-sec', 'saudi');
  await expect(page.locator('#dStatus')).toHaveValue('details');
  await expect(page.locator('#stBy')).toContainText('Set automatically');
  // The lowest fare sent is the quoted amount, and the enquiry is Fare Quoted.
  await page.evaluate(() => openLead(2));
  await expect(page.locator('#dFare')).toHaveValue('18500');
  await expect(page.locator('#dStatus')).toHaveValue('quoted');
});

test('what staff set stays; a later message updates only what nobody touched', async ({ page }) => {
  const { saved } = await boot(page);
  await page.evaluate(() => openLead(1));
  await page.fill('#dTo', 'Madinah (MED)');
  await page.selectOption('#dStatus', 'contacted');
  await page.click('#btnDrSave');
  await expect.poll(() => saved(1)?.to).toBe('Madinah (MED)');
  expect(saved(1).status).toBe('contacted');
  const next = plus(33);
  const e = await page.evaluate(d => { const l = leads.find(x => x.Id === 1); l.TravelRoute = 'Calicut → Riyadh'; l.TravelTrips = JSON.stringify([{ id: 'a1', route: 'Calicut → Riyadh', depart: d, ret: '', auto: true }]); delete l._enqs; const e = active(l); return { from: e.from, to: e.to, depart: e.depart, status: e.status }; }, next);
  expect(e).toEqual({ from: 'Calicut', to: 'Madinah (MED)', depart: next, status: 'contacted' });
  // A field cleared by hand is not filled again with the same value.
  await page.evaluate(() => openLead(2));
  await page.fill('#dFare', '');
  await page.click('#btnDrSave');
  await expect.poll(() => saved(2) && (saved(2).fare || 0)).toBe(0);
  expect(await page.evaluate(() => { const l = leads.find(x => x.Id === 2); delete l._enqs; return active(l).fare || 0; })).toBe(0);
  // Back to automatic.
  await page.evaluate(() => openLead(1));
  await page.click('#stAuto');
  await expect(page.locator('#dStatus')).toHaveValue('details');
});

test('personal and staff numbers stay out of the enquiries; one can be marked and put back', async ({ page }) => {
  const { leads } = await boot(page);
  page.on('dialog', d => d.accept());
  await page.click('#sideNav [data-page="leads"]');
  await expect(page.locator('#leadsCount')).toContainText('4');
  await expect(page.locator('#leadsBody')).not.toContainText('Salim Driver');
  await expect(page.locator('#leadsBody')).not.toContainText('Office Riyadh');
  await page.selectOption('#fWho', 'ex');
  await expect(page.locator('#leadsBody')).toContainText('Salim Driver');
  await page.selectOption('#fWho', '');
  await page.selectOption('#fCategory', 'Visa');
  await expect(page.locator('#leadsBody tr')).toHaveCount(1);
  await expect(page.locator('#leadsBody')).toContainText('Rashid');
  await page.selectOption('#fCategory', '');
  await page.evaluate(() => openLead(6));
  await page.click('#drActs [data-act="exclude"]');
  await expect(page.locator('#leadsBody')).not.toContainText('Nisha');
  expect(leads.find(l => l.Id === 6)).toMatchObject({ Tags: 'Personal', OptOut: 'Yes' });
  await page.evaluate(() => openLead(6));
  await page.click('#drActs [data-act="exclude"]');
  await expect(page.locator('#leadsBody')).toContainText('Nisha');
  // Settings list
  await page.evaluate(() => go('settings'));
  await expect(page.locator('#sExcluded')).toHaveValue('+966 50 000 0005, Riyadh office');
  await page.fill('#sExcluded', '+966 50 000 0005, Riyadh office\n98000 00006 Nisha home');
  expect(await page.evaluate(() => readExcluded())).toEqual([{ phone: '966500000005', name: 'Riyadh office' }, { phone: '9800000006', name: 'Nisha home' }]);
});

test('Inbox: labels under each chat, filters by status, category and country', async ({ page }) => {
  await boot(page);
  const f = await inbox(page);
  await expect(row(f, 'Mohammed Ashraf')).toContainText('Air Ticket');
  await expect(row(f, 'Mohammed Ashraf')).toContainText('Calicut → Jeddah');
  await expect(row(f, 'Mohammed Ashraf')).toContainText('Details Collected');
  await expect(row(f, 'Mohammed Ashraf').locator('.wn')).toContainText('Calicut');
  await expect(row(f, 'Fathima')).toContainText('Docs pending');
  await expect(row(f, 'Rashid')).toContainText('Booking closed');
  await expect(row(f, 'Salim')).toHaveCount(0);
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT + '/list.png' });
  const names = async () => (await f.locator('.contact .name').allTextContents()).map(s => s.trim());
  await f.locator('#fcFlt [data-k="st"]').selectOption('g:done');
  await expect.poll(names).toEqual(['Rashid K']);
  await f.locator('#fcFlt [data-k="st"]').selectOption('g:enq');
  await f.locator('#fcFlt [data-k="cat"]').selectOption('Air Ticket');
  await expect.poll(names).toEqual(['Mohammed Ashraf', 'Fathima Beevi']);
  await f.locator('#fcFlt [data-k="sec"]').selectOption('uae');
  await expect.poll(names).toEqual(['Fathima Beevi']);
  await f.locator('#fcFlt [data-clear]').click();
  await expect(f.locator('.contact')).toHaveCount(4);
  await f.locator('#tvRow [data-f="fc-ex"]').click();
  await expect(f.locator('.contact')).toHaveCount(2);
});

test('Inbox: the right column edits Travel From, Travel To, date and fare; typing survives a refresh', async ({ page }) => {
  const { saved } = await boot(page);
  const f = await inbox(page);
  await row(f, 'Mohammed Ashraf').click();
  const q = f.locator('#infoPanel .fc-q');
  await expect(q.locator('[data-f="from"]')).toHaveValue('Calicut');
  await expect(q.locator('[data-f="to"]')).toHaveValue('Jeddah');
  await expect(q.locator('[data-f="depart"]')).toHaveValue(DEP);
  if (process.env.SHOT) { await page.mouse.move(700, 600); await page.waitForTimeout(900); await page.screenshot({ path: process.env.SHOT + '/chat.png' }); }
  await q.locator('[data-f="fare"]').fill('17900');
  await page.evaluate(() => { _mapSig = ''; sendInboxMap(); });
  await expect(q.locator('[data-f="fare"]')).toHaveValue('17900');
  await q.locator('[data-f="to"]').fill('Dammam (DMM)');
  await q.locator('[data-c="fc-save"]').click();
  await expect.poll(() => saved(1)?.fare).toBe(17900);
  expect(saved(1)).toMatchObject({ from: 'Calicut', to: 'Dammam (DMM)', status: 'quoted', depart: DEP });
  await expect(row(f, 'Mohammed Ashraf')).toContainText('Fare Quoted');
  await expect(row(f, 'Mohammed Ashraf')).toContainText('Dammam');
  // Lost needs a reason: the CRM says so and nothing is saved.
  await q.locator('[data-f="status"]').selectOption('lost');
  await q.locator('[data-c="fc-save"]').click();
  await expect(q.locator('.err')).toContainText('Choose why');
  expect(saved(1).status).toBe('quoted');
});

test('PC: rows wider than their box get ‹ › buttons', async ({ page }) => {
  await boot(page);
  const f = await inbox(page);
  const row = f.locator('#tvRow'), right = f.locator('.lv-hs:has(#tvRow) .lv-hs-r'), left = f.locator('.lv-hs:has(#tvRow) .lv-hs-l');
  await expect(right).toBeVisible();
  await expect(left).toBeHidden();
  await right.click();
  await expect(left).toBeVisible();
  await expect.poll(() => row.evaluate(el => el.scrollLeft)).toBeGreaterThan(50);
  for (let i = 0; i < 6 && await right.isVisible(); i++) { await right.click(); await page.waitForTimeout(350); }
  await expect(right).toBeHidden();
});

// The coloured stages row ("All stages / New inquiry / First call…") could not be moved on a PC.
for (const width of [1366, 1920]) test(`PC ${width}: every stage can be reached with the arrow or the wheel, and clicked`, async ({ page }) => {
  await page.setViewportSize({ width, height: 800 });
  await boot(page);
  const f = await inbox(page);
  const row = f.locator('#stageRow'), box = f.locator('.lv-hs:has(#stageRow)'), last = row.locator('.stp').last();
  await expect(row).toBeVisible();
  await expect(box.locator('.lv-hs-r')).toBeVisible();
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/stages-${width}.png` });
  for (let i = 0; i < 8 && await box.locator('.lv-hs-r').isVisible(); i++) { await box.locator('.lv-hs-r').click(); await page.waitForTimeout(350); }
  await expect(last).toBeInViewport({ ratio: 1 });
  await last.click();
  await expect(row.locator('.stp').last()).toHaveClass(/active/);
  await row.evaluate(el => { el.scrollLeft = 0; });
  await row.hover();
  await page.mouse.wheel(0, 200);
  await expect.poll(() => row.evaluate(el => el.scrollLeft)).toBeGreaterThan(50);
});
