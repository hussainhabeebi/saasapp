// Travel CRM — lead status and follow-ups:
//   • 📌 Status Board: Lost / First call done / Not reachable always on the board, a follow-up time,
//     the 📅 follow-up calendar (today's pending + month grid) and the 📨 Auto messages settings;
//   • 💬 Travel Inbox (chats.html?skin=travel): status + follow-up in the customer column, a quote
//     filed to Trips and put in the reply box, and the board's changes arriving live.
// Hermetic file:// setup, same stubs as travel-status.spec.js / travel-inbox.spec.js.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const file = p => 'file://' + path.resolve(__dirname, '..', p);
const WORKER = 'https://leadvyne-api-proxy.leadvyne.workers.dev';
const localDay = n => { const d = new Date(); d.setDate(d.getDate() + n); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
const minsAgo = m => new Date(Date.now() - m * 60000).toISOString();

async function bootBoard(page) {
  const patches = [];
  await page.route('**/*', async route => {
    const req = route.request(), url = req.url();
    if (url.startsWith('file://')) return route.continue();
    if (url.startsWith(WORKER + '/nocodb/api/v2/meta/tables/')) return route.fulfill({ json: req.method() === 'POST' ? {} : { columns: [{ title: 'Name' }] } });
    if (url.startsWith(WORKER + '/nocodb/api/v2/tables/') && req.method() === 'PATCH') { patches.push(JSON.parse(req.postData())); return route.fulfill({ json: { Id: 1 } }); }
    return route.abort();
  });
  await page.goto(file('dashboard.html'), { waitUntil: 'domcontentloaded' });
  await page.evaluate(({ today, later }) => {
    document.getElementById('app').classList.add('show');
    document.getElementById('gate')?.style.setProperty('display', 'none');
    const now = new Date().toISOString();
    // @ts-ignore
    clientId = 7; myEmail = 'boss@example.com'; sessionToken = 't';
    // @ts-ignore
    clientRecord = { industry: 'travel', ta_enabled: 'No', authentik_email: 'boss@example.com', flow_json: JSON.stringify({ travelStages: [{ key: 'not_reachable', hidden: true }, { key: 'lost', hidden: true }] }) };
    // @ts-ignore
    allLeads = [
      { Id: 1, Name: 'Asha', Phone: '911', Owner: '', Date: now, Stage: 'new', TravelStatus: 'follow_up_pending', TravelFollowUpAt: today + 'T00:01' },
      { Id: 2, Name: 'Ravi', Phone: '912', Owner: '', Date: now, Stage: 'new', TravelStatus: 'follow_up_pending', TravelFollowUpAt: later },
      { Id: 3, Name: 'Meera', Phone: '913', Owner: '', Date: now, Stage: 'new', TravelStatus: 'quote_sent' },
    ];
    // @ts-ignore
    applyTheme('travel');
    // @ts-ignore
    navigate('tvstatus');
  }, { today: localDay(0), later: localDay(3) });
  return { patches };
}

test('Status Board: Lost and Not reachable cannot be hidden; a follow-up gets a time; calendar shows today and upcoming', async ({ page }) => {
  const { patches } = await bootBoard(page);
  // Hidden in the account's saved stages, but locked: both still show.
  await expect(page.locator('#tsBody .tsb-chip[data-status="not_reachable"]')).toBeVisible();
  await page.locator('#tsBody .tsb-group[data-group="__lost"]').click();
  await expect(page.locator('#tsBody .tsb-chip[data-status="lost"]')).toBeVisible();
  await page.locator('#tsBody .tsb-group[data-group=""]').click();

  // A time earlier today is already overdue.
  await expect(page.locator('#tsBody .tsb-row[data-lead="1"] .tsb-fu')).toContainText('Overdue');
  await expect(page.locator('#tsBody .tsb-row[data-lead="1"] .tsb-fu')).toContainText('12:01 AM');

  // Meera → Follow up pending, in 3 days at 4:30 PM.
  await page.locator('#tsBody .tsb-row[data-lead="3"] .tsb-pill').click();
  await page.locator('#tsbSheet .tsb-opt[data-status="follow_up_pending"]').click();
  await page.locator('#tsbTime').fill('16:30');
  await page.locator('#tsbSheet .tsb-dates button[data-days="3"]').click();
  await expect.poll(() => patches.find(x => x.Id === 3)?.TravelFollowUpAt).toMatch(/^\d{4}-\d{2}-\d{2}T16:30$/);
  expect(patches.find(x => x.Id === 3).TravelStatus).toBe('follow_up_pending');
  await expect(page.locator('#tsBody .tsb-row[data-lead="3"] .tsb-fu')).toContainText('4:30 PM');

  // Lost from the picker asks why, like the other lost stages.
  await page.locator('#tsBody .tsb-row[data-lead="2"] .tsb-pill').click();
  await page.locator('#tsbSheet .tsb-opt[data-status="lost"]').click();
  await page.locator('#tsbSheet .tsb-reasons [data-reason="No response"]').click();
  await expect.poll(() => patches.find(x => x.Id === 2 && x.TravelStatus)).toMatchObject({ Id: 2, TravelStatus: 'lost', TravelLostReason: 'No response', Stage: 'lost' });

  // 📅 Calendar: today's pending on the left, every follow-up on its day.
  await page.locator('.tsb-seg button[data-view="cal"]').click();
  const today = page.locator('.tsc-today');
  await expect(today).toContainText("Today's follow-ups");
  await expect(today.locator('.tsc-it')).toHaveCount(1);
  await expect(today).toContainText('Asha');
  await expect(today).toContainText('1 upcoming');
  await expect(page.locator(`.tsc-day[data-day="${localDay(0)}"]`)).toContainText('Asha');
  await expect(page.locator(`.tsc-day[data-day="${localDay(0)}"]`)).toHaveClass(/today/);
  // Meera's day may be next month: step there if needed.
  const meeraDay = localDay(3);
  if (meeraDay.slice(0, 7) !== localDay(0).slice(0, 7)) await page.locator('.tsc-nav button[aria-label="Next month"]').click();
  await expect(page.locator(`.tsc-day[data-day="${meeraDay}"]`)).toContainText('4:30 PM Meera');
});

test('Status Board: 📨 Auto messages settings are saved on the account and need a template', async ({ page }) => {
  const { patches } = await bootBoard(page);
  await expect(page.locator('.tsb-preset[data-fua]')).toContainText('Off');
  await page.locator('.tsb-preset[data-fua]').click();
  await page.locator('#fuaOn').check();
  await page.locator('#fuaDays').fill('3');
  await page.locator('#fuaMax').fill('2');
  await page.locator('#fuaSave').click();
  await expect(page.locator('#fuaErr')).toContainText('approved WhatsApp template');
  await page.locator('#fuaTpl').fill('trip_checkin');
  await page.locator('#fuaSave').click();
  await expect.poll(() => patches.find(p => 'travel_followup_auto' in p)).toBeTruthy();
  const saved = JSON.parse(patches.find(p => 'travel_followup_auto' in p).travel_followup_auto);
  expect(saved).toMatchObject({ enabled: true, after_days: 3, max_followups: 2, template: 'trip_checkin', reply_stage: 'auto', lost_after: true });
  expect(saved.statuses).toEqual(['not_reachable', 'quote_sent', 'follow_up_pending']);
  await expect(page.locator('.tsb-preset[data-fua]')).toContainText('On');
});

function conv(id, name, phone) {
  return { lead_id: id, client_id: 48, channel: 'whatsapp', name, phone, conv_id: String(500 + id), inbox_id: '9', status: 'open', handover: 'No', assignee_email: '',
    priority: 0, labels: '', labels_key: ',', pinned: 0, unread_count: 0, last_read_at: minsAgo(9999), last_message_id: id, last_message_at: minsAgo(id),
    last_message_preview: `hello ${id}`, last_message_dir: 'in', last_sender: 'customer', last_customer_at: minsAgo(id), synced: 1, updated_at: minsAgo(60) };
}

test.describe('Travel Inbox: status, follow-up and quote in the customer column', () => {
  test.use({ viewport: { width: 1700, height: 950 } });

  test('set status and follow-up, send a quote, and take the board\'s change live', async ({ page }) => {
    const leadPatches = [], tripPosts = [];
    const rows = [conv(1, 'Murshid', '919800000001'), conv(2, 'Asha', '919800000002')];
    await page.route('**/*', route => {
      const req = route.request(), url = new URL(req.url());
      if (url.protocol === 'file:') return route.continue();
      const p = url.pathname;
      if (p.endsWith('/session/me')) return route.fulfill({ json: { email: 'o@x.test', client: { authentik_email: 'o@x.test', industry: 'travel', business_name: 'Skyline Travels', ta_enabled: 'Yes', currency: 'INR', ta_table_ids: JSON.stringify({ bookings: 'bk', cases: 'cs' }) } } });
      if (p.endsWith('/chats/v2/bootstrap')) return route.fulfill({ json: { version: 'v1', me: { email: 'o@x.test', staff: false }, agents: [], labels: [], inboxes: [], canned: [], settings: {}, views: [], macros: [] } });
      if (p.endsWith('/chats/v2/counts')) return route.fulfill({ json: { all: 2, unread: 0, unread_by_channel: { whatsapp: 0, instagram: 0 } } });
      if (p.endsWith('/chats/v2/list')) return route.fulfill({ json: { rows: url.searchParams.get('updated_since') !== null ? [] : rows, cursor: null } });
      if (p.endsWith('/chats/v2/thread')) return route.fulfill({ json: { messages: [{ id: 1, role: 'user', content: 'Hi', ts: minsAgo(5) }], has_more: false, conversation: rows[1] } });
      if (p.endsWith('/tables/bk/records')) { if (req.method() === 'POST') { tripPosts.push(JSON.parse(req.postData())); return route.fulfill({ json: { Id: 99 } }); } return route.fulfill({ json: { list: [] } }); }
      if (p.endsWith('/tables/cs/records')) return route.fulfill({ json: { list: [] } });
      if (p.includes('/meta/tables/')) return route.fulfill({ json: req.method() === 'POST' ? {} : { columns: [{ title: 'Name' }] } });
      if (/\/tables\/[^/]+\/records$/.test(p) && req.method() === 'PATCH') { leadPatches.push(JSON.parse(req.postData())); return route.fulfill({ json: { Id: 2 } }); }
      return route.fulfill({ json: {} });
    });
    await page.goto(file('chats.html') + '?client=48&token=t&skin=travel', { waitUntil: 'domcontentloaded' });
    await page.locator('#list .contact', { hasText: 'Asha' }).click();
    const info = page.locator('#infoPanel');
    await expect(info).toBeVisible();
    const st = info.locator('.tv-lst');
    await expect(st.locator('select')).toHaveValue('new');

    // Not reachable saves at once.
    await st.locator('select').selectOption('not_reachable');
    await expect.poll(() => leadPatches.at(-1)?.TravelStatus).toBe('not_reachable');
    expect(leadPatches.at(-1)).toMatchObject({ Id: 2, TravelStatusBy: 'o@x.test' });
    expect(JSON.parse(leadPatches.at(-1).TravelStatusLog)[0]).toMatchObject({ from: 'new', to: 'not_reachable' });

    // Follow up pending asks for the date and time.
    await st.locator('select').selectOption('follow_up_pending');
    await st.locator('.tv-fu-d').fill(localDay(2));
    await st.locator('.tv-fu-t').fill('11:15');
    await st.locator('[data-c="st-save"]').click();
    await expect.poll(() => leadPatches.at(-1)?.TravelFollowUpAt).toBe(localDay(2) + 'T11:15');
    await expect(info.locator('.tv-lst')).toContainText('11:15');

    // ＋ Quote: filed as a Quoted trip, the reply box filled, the enquiry marked Quote sent.
    await info.locator('[data-c="quote"]').click();
    const q = info.locator('.tv-q');
    await q.locator('.q-dest').fill('Kashmir 5N/6D');
    // The dashboard refreshing the lead repaints the panel: what was typed, and the cursor, stay.
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { source: window.parent, data: { source: 'lv-dashboard', leadPatch: { leadId: 2, patch: { Notes: 'x' } } } })));
    await expect(q.locator('.q-dest')).toHaveValue('Kashmir 5N/6D');
    await expect(q.locator('.q-dest')).toBeFocused();
    await q.locator('.q-dep').fill(localDay(30));
    await q.locator('.q-pax').fill('2');
    await q.locator('.q-price').fill('64000');
    await q.locator('.q-inc').fill('Houseboat, Gulmarg gondola');
    await q.locator('.q-adv').fill('20000');
    await q.locator('[data-c="q-save"]').click();
    await expect.poll(() => tripPosts.length).toBe(1);
    expect(tripPosts[0]).toMatchObject({ client_name: 'Asha', package_name: 'Kashmir 5N/6D', sell_price: 64000, currency: 'INR', status: 'quoted', lead_id: '2', pax: 2, client_id: '48' });
    await expect(page.locator('#msg')).toHaveValue(/Here is your quote:[\s\S]*Kashmir 5N\/6D[\s\S]*₹64,000[\s\S]*₹32,000 per person[\s\S]*advance of ₹20,000/);
    await expect.poll(() => leadPatches.at(-1)?.TravelStatus).toBe('quote_sent');
    await expect(info.locator('.tv-q')).toHaveCount(0);

    // The 📌 Status Board saved a change → it shows here without a reload.
    await page.evaluate(() => window.postMessage({ source: 'lv-dashboard', leadPatch: { leadId: 2, patch: { TravelStatus: 'negotiating' } } }, '*'));
    await expect(info.locator('.tv-lst select')).toHaveValue('negotiating');
  });
});
