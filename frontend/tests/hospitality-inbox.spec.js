// Hospitality Inbox: the Hospitality Skin's Inbox page (chats.html?skin=hospitality +
// chats-hospitality.js) opened inside the skin, every request mocked.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const pageUrl = 'file://' + path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../hospitality-skin.html');
const ME = 'owner@stays.example';
const ago = m => new Date(Date.now() - m * 60000).toISOString();
const day = n => ago(-n * 1440).slice(0, 10);
const booking = (id, lead, from, to, status, total, received) => ({ id, ref: 'HT-0000' + id, unit_id: 1, lead_id: lead, guest_name: 'Guest ' + lead, guest_phone: '', check_in: day(from), check_out: day(to), nights: to - from, adults: 2, status, currency: 'INR', total_amount: total, money: { total, extras: 0, received, refunded: 0, balance: total - received, currency: 'INR' } });
const BOOKINGS = [booking(1, 2, 3, 5, 'confirmed', 10000, 4000), booking(2, 90, 0, 1, 'checked_in', 9000, 9000)];

async function boot(page, { noAccess = false, bookings = BOOKINGS, odd = {}, record = {}, size = { width: 1600, height: 850 } } = {}) {
  const calls = [], errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.setViewportSize(size);
  await page.addInitScript(me => { localStorage.setItem('lv_session', 't'); localStorage.setItem('lv_me_email', me); }, ME);
  const rows = Array.from({ length: 120 }, (_, i) => ({ lead_id: i + 1, client_id: 7, channel: 'whatsapp', name: 'Guest ' + (i + 1), phone: '9198000' + (10000 + i), conv_id: String(i + 1), inbox_id: '9', status: 'open', handover: 'No', handover_by: '', assignee_email: '', labels: '', labels_key: ',', pinned: 0, unread_count: 0, last_message_id: i, last_message_at: ago(i * 10 + 1), last_message_preview: 'hello', last_message_dir: 'in', last_customer_at: ago(i * 10 + 1), stage: i % 2 ? 'human_handover' : '', updated_at: ago(i), ...odd[i + 1] }));
  const client = { Id: 7, client_name: 'Hill Stays', industry: 'hospitality', hospitality_enabled: 'Yes', hospitality_style: 'hillora', custom_dashboard: 'hospitality', authentik_email: ME, team_permissions: '{}', ...record };
  await page.route('**/*', route => {
    const req = route.request(), u = new URL(req.url()), p = u.pathname, q = u.searchParams, j = (json, status = 200) => route.fulfill({ status, json });
    if (u.protocol === 'file:') return route.continue();
    if (!u.hostname.endsWith('workers.dev')) return route.abort();
    calls.push({ m: req.method(), p, q: Object.fromEntries(q) });
    if (p === '/session/me') return j({ client_id: '7', email: ME, client });
    if (p === '/hospitality/skin/accounts') return noAccess ? j({ error: 'You do not have access to Hospitality.' }, 403) : j({ today: day(0), methods: ['UPI'], properties: [], payments: [], units: [{ id: 1, name: 'Mist Villa', active: 1, base_rate: 5000, currency: 'INR' }], bookings });
    if (p === '/hospitality/skin/flow') return j({ active: true });
    if (p === '/hospitality/skin/options') return j({ header: 'Available stays', none: 'Sorry, full', options: [{ unit_id: 1, name: 'Mist Villa', type: 'Pool Villa', quote: { priced: true, nights: 2, rooms: 1, total: 12000, currency: 'INR' }, text: '*Option {n}* Mist Villa' }] });
    if (p.endsWith('/v2/bootstrap')) return j({ version: 'v1', me: { email: ME }, agents: [{ email: ME, name: 'Boss' }], labels: [], inboxes: [], canned: [], settings: {}, views: [], macros: [] });
    if (p.endsWith('/v2/counts')) return j({ all: 120, unread: 0, needs: 0, mine: 0, unassigned: 120, unread_by_channel: {}, by_stage: { new: { whatsapp: 60 }, human_handover: { whatsapp: 60 } } });
    if (p.endsWith('/v2/list')) { if (q.has('updated_since')) return j({ rows: [] }); const L = rows.filter(r => !q.get('stage') || r.stage === q.get('stage')), s = +(q.get('cursor') || 0); return j({ rows: L.slice(s, s + 40), cursor: s + 40 < L.length ? String(s + 40) : null }); }
    if (p.endsWith('/v2/thread')) return j({ messages: [{ id: 1, role: 'user', content: 'Hi', ts: ago(5) }], has_more: false });
    if (/\/records\/\d+$/.test(p)) return j({ Id: Number(p.split('/').pop()), QualAnswers: JSON.stringify({ hillora_checkin: day(10), hillora_checkout: day(12), hillora_guests: '4', hillora_requirement: 'Pool Villa' }) });
    if (p.includes('/meta/')) return j({ columns: ['Id', 'Name', 'Phone', 'Stage', 'QualAnswers', 'Date'].map(title => ({ title })) });
    if (p.startsWith('/nocodb/')) return j({ list: rows.map(r => ({ Id: r.lead_id, Name: r.name, Phone: r.phone, Stage: r.stage, Date: day(0) })) });
    return j({ ok: true, list: [] });
  });
  await page.goto(pageUrl + '#inbox');
  const f = page.frameLocator('#frames iframe.on');
  await expect(f.locator('.contact').first()).toBeVisible();
  return { calls, errors, f };
}
const chats = page => page.frames().find(x => x.url().includes('chats.html'));
const inView = page => chats(page).evaluate(() => { const L = document.getElementById('list').getBoundingClientRect(); return [...document.querySelectorAll('.contact')].filter(c => { const r = c.getBoundingClientRect(); return r.bottom > L.top + 5 && r.top < L.bottom - 5; }).length; });
const sent = calls => calls.filter(c => c.p.endsWith('/chat/send'));

test('leaving a scrolled Inbox and coming back still shows the chats', async ({ page }) => {
  await boot(page, { bookings: [] });
  await chats(page).evaluate(() => { document.getElementById('list').scrollTop = 1500; });
  await expect.poll(() => inView(page)).toBeGreaterThan(5);
  await page.click('#sideNav [data-page="pipeline"]');
  await chats(page).evaluate(() => window.renderContacts());     // a new message while it is hidden
  await page.click('#sideNav [data-page="inbox"]');
  await expect.poll(() => inView(page)).toBeGreaterThan(5);
});

test('one chat with an unusable value does not blank the list', async ({ page }) => {
  const { f } = await boot(page, { odd: { 2: { name: 5 } } });
  await expect(f.locator('.contact', { hasText: 'Guest 3' })).toBeVisible();
  await expect(f.locator('.contact[data-id="2"]')).toBeVisible();
});

test('a client whose flow_json is null still gets full chat rows and folders', async ({ page }) => {
  const { f, errors } = await boot(page, { record: { flow_json: null } });
  const row = f.locator('.contact[data-id="2"]');
  await expect(row.locator('.avatar')).toHaveText('G');
  await expect(row.locator('.preview')).toContainText('hello');
  await expect(row).toContainText('Details received');
  await expect(f.locator('#hsFolders .fh b')).toHaveText('Hill Stays');
  await expect(f.locator('#hsFolders [data-k="unread"]')).toBeVisible();
  await expect(f.locator('#hsFolders [data-s="due"]')).toContainText('1');
  expect(errors).toEqual([]);
});

test('folders, the booking on a chat, its strip and ready replies; nothing is sent by itself', async ({ page }) => {
  const { f, calls, errors } = await boot(page);
  await expect(f.locator('.contact', { hasText: 'Guest 2' }).first()).toContainText('Balance due');
  await expect(f.locator('#hsFolders [data-s="now"]')).toContainText('1');          // guest 90: fetched, though not in the first 40
  await f.locator('#hsFolders [data-s="due"]').click();
  await expect(f.locator('.contact')).toHaveCount(1);
  await f.locator('#hsFolders [data-g="human_handover"]').click();
  await expect(f.locator('#hsFolders [data-g="human_handover"]')).toContainText('Details received');
  await expect.poll(() => calls.some(c => c.p.endsWith('/v2/list') && c.q.stage === 'human_handover')).toBe(true);
  await f.locator('#hsFolders [data-k="all"]').click();
  await f.locator('.contact', { hasText: 'Guest 2' }).first().click();
  const strip = f.locator('#hsStrip');
  await expect(strip).toContainText('Mist Villa');
  await expect(strip).toContainText('₹4,000 / ₹10,000');
  await strip.getByRole('button', { name: 'Balance reminder' }).click();
  await expect(f.locator('#rvText')).toHaveValue(/₹6,000 is pending/);
  expect(sent(calls)).toEqual([]);
  await f.locator('#rvOv').getByRole('button', { name: 'Cancel' }).click();
  await strip.getByRole('button', { name: 'Open booking' }).click();
  await expect(page.locator('.drawer')).toContainText('HT-00001');
  expect(errors).toEqual([]);
});

test('free stays are found and worded inside the chat, with the dates the guest gave', async ({ page }) => {
  const { f, calls } = await boot(page);
  await f.locator('.contact', { hasText: 'Guest 4' }).first().click();
  await expect(f.locator('#hsStrip')).toContainText('4 guests');
  await f.locator('#hsStrip [data-h="find"]').click();
  await expect(f.locator('.hs-find [name="checkin"]')).toHaveValue(day(10));
  await f.locator('.hs-find').getByRole('button', { name: 'Check availability' }).click();
  await expect(f.locator('.hs-find .opt')).toContainText('₹12,000');
  await f.locator('.hs-find [data-send]').click();
  await expect(f.locator('#rvText')).toHaveValue(/Available stays[\s\S]*\*Option 1\* Mist Villa/);
  expect(sent(calls)).toEqual([]);
  await f.locator('#rvOv').getByRole('button', { name: 'Cancel' }).click();
  await f.locator('.hs-find .opt [data-b]').click();
  await expect(page.locator('.modal [data-k="total_amount"]')).toHaveValue('12000');
  await expect(page.locator('.modal [data-k="check_in"]')).toHaveValue(day(10));
});

test('a teammate without the Hospitality module gets the inbox without bookings', async ({ page }) => {
  const { f, errors } = await boot(page, { noAccess: true });
  await f.locator('.contact').nth(3).click();
  await expect(f.locator('#hsStrip')).toBeVisible();
  await expect(f.locator('#hsStrip [data-h="book"], #hsStrip [data-h="find"], #hsFolders [data-s]')).toHaveCount(0);
  await expect(f.locator('#hsFolders [data-g="won"]')).toContainText('Booked');
  expect(errors).toEqual([]);
});

test('phone: stay chips over the list, the strip fits', async ({ page }) => {
  const { f } = await boot(page, { size: { width: 390, height: 844 } });
  await expect(f.locator('#hsRow [data-s="due"]')).toContainText('1');
  await f.locator('.contact', { hasText: 'Guest 2' }).first().click();
  await expect(f.locator('#hsStrip')).toContainText('Mist Villa');
  expect(await chats(page).evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
