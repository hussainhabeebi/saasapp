// KMC in the phone app (frontend/kmc-phone.js): Prime attention's six lists, a Call tap saved as an
// attempt only, outcomes, callbacks, filters. NocoDB and the Worker are mocked.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// Served from a made-up https address, not file://, where Chromium sometimes loses localStorage on reload.
test.use({ serviceWorkers: 'block' });
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), mUrl = 'https://app.test/m.html';
const ME = 'sales@kmc.test', H = 36e5, ago = h => new Date(Date.now() - h * H).toISOString();
const pad = n => String(n).padStart(2, '0');
const at = h => { const d = new Date(Date.now() + h * H); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const call = (outcome, h) => JSON.stringify([{ outcome, at: ago(h), by: ME }]);
const STAGES = [['new', 'New Enquiry', '#64748B', 'open'], ['c_qualified', 'Qualified', '#2563EB', 'open'], ['c_no_response', 'No Response', '#BE185D', 'open'], ['quote_sent', 'Quotation Sent', '#7C3AED', 'open'], ['booking_closed', 'Confirmed', '#16A34A', 'won'], ['lost', 'Lost', '#DC2626', 'lost']]
  .map(([key, label, color, outcome]) => ({ key, label, color, outcome, icon: '' }));
const DATA = () => [
  { Id: 1, Name: 'Older New', Phone: '919800000001', Date: ago(50), Stage: 'new', Owner: ME },
  { Id: 2, Name: 'Newer New', Phone: '919800000002', Date: ago(2), Stage: 'new', Owner: ME },
  { Id: 3, Name: 'No Pickup', Phone: '919800000003', Date: ago(60), Stage: 'new', Owner: ME, CallLog: call('No Answer', 5) },
  { Id: 4, Name: 'Late Callback', Phone: '919800000004', Date: ago(60), Stage: 'new', Owner: ME, CallLog: call('Callback Requested', 9), ReminderDate: at(-1) },
  { Id: 5, Name: 'Future Callback', Phone: '919800000005', Date: ago(90), Stage: 'new', Owner: ME, CallLog: call('Callback Requested', 9), ReminderDate: at(30) },
  { Id: 6, Name: 'Silent Quote', Phone: '919800000006', Date: ago(90), Stage: 'new', TravelStatus: 'quote_sent', Owner: ME, CallLog: call('Interested', 80), ReminderDate: at(40), LastMsgAt: ago(30), LastCustomerMsgAt: ago(70) },
  { Id: 7, Name: 'Booked', Phone: '919800000007', Date: ago(90), Stage: 'won', TravelStatus: 'booking_closed', Owner: ME },
  { Id: 8, Name: 'Removed', Phone: '919800000008', Date: ago(90), Stage: 'new', OffPipeline: 'Yes', Owner: ME },
];
async function open(page, { kmc = true, data = DATA(), noScript = () => false, mock = () => false } = {}) {
  await page.setViewportSize({ width: 390, height: 844 });
  const patches = [], wa = [], errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => { localStorage.setItem('lv_cid', '9'); localStorage.setItem('lv_session', 't'); });
  await page.route('**/*', route => {
    const req = route.request(), url = new URL(req.url());
    if (url.pathname.endsWith('/kmc-phone.js') && noScript()) return route.abort();
    if (url.host === 'app.test') return route.fulfill({ path: path.join(ROOT, url.pathname) }).catch(() => route.abort());
    if (mock(route, url, req)) return;
    if (url.pathname === '/session/me') return route.fulfill({ json: { email: ME, client: { authentik_email: ME, client_name: 'KMC', industry: 'travel', ...(kmc ? { custom_dashboard: 'kmc' } : {}) } } });
    if (url.pathname === '/kmc/stages') return route.fulfill({ json: { stages: STAGES } });
    if (url.pathname === '/chats/v2/list') return route.fulfill({ json: { rows: [] } });
    if (url.pathname === '/wa/send') { wa.push(req.postDataJSON()); return route.fulfill({ status: 409, json: { error: "WhatsApp's 24-hour window is closed" } }); }
    if (/\/records$/.test(url.pathname) && req.method() === 'PATCH') { const b = req.postDataJSON(); patches.push(b); Object.assign(data.find(l => l.Id === b.Id), b); return route.fulfill({ json: { Id: b.Id } }); }
    const one = url.pathname.match(/\/records\/(\d+)$/); if (one) return route.fulfill({ json: data.find(l => l.Id === Number(one[1])) });
    if (/\/records$/.test(url.pathname)) return route.fulfill({ json: { list: data, pageInfo: { isLastPage: true } } });
    return route.fulfill({ json: {} });
  });
  await page.goto(mUrl);
  await expect(page.locator('#attn .lead').first()).toBeVisible();
  return { data, patches, wa, errors };
}
const tab = (page, k) => page.locator(`#attn [data-k="${k}"]`);
const names = page => page.locator('#attnList .nm').allTextContents();
const log = l => JSON.parse(l.CallLog);

test('six lists with counts; oldest first, overdue on top in red; closed and removed enquiries stay out', async ({ page }) => {
  const { errors } = await open(page);
  expect(await page.locator('#attn .kp-tabs b').allTextContents()).toEqual(['2', '0', '1', '2', '1', '1']);
  expect(await names(page)).toEqual(['Older New', 'Newer New']);
  await tab(page, 'cb').click();
  expect(await names(page)).toEqual(['Late Callback', 'Future Callback']);
  await expect(page.locator('#attnList .lead').first()).toHaveClass(/kp-late/); await expect(page.locator('#attnList .late')).toContainText('Overdue');
  await tab(page, 'unans').click(); await expect(page.locator('#attnList .lead')).toContainText('Quotation Sent');
  const box = await page.locator('#attn .kp-tabs').evaluate(e => [e.scrollWidth > e.clientWidth, document.documentElement.scrollWidth <= innerWidth]);
  expect(box).toEqual([true, true]); expect(errors).toEqual([]);
});

test('a Call tap is only an attempt; the outcome completes the same entry', async ({ page }) => {
  const { data, wa } = await open(page);
  await page.locator('#attnList .lead', { hasText: 'Older New' }).locator('[data-act="call"]').click();
  await expect.poll(() => data[0].CallLog && log(data[0])[0].outcome).toBe('Attempted');
  await expect(tab(page, 'first').locator('b')).toHaveText('1');
  await page.evaluate(() => KmcPhone.tab('first'));   // the test browser drops taps after a tel: link (no dialer)
  await expect(page.locator('#attnList .lead')).toContainText('Call Attempted');
  await page.evaluate(() => checkCallReturn());
  await page.locator('#callSheet [data-o="No Answer"]').dispatchEvent('click'); await page.locator('#csSave').dispatchEvent('click');
  await expect.poll(() => log(data[0])[0].outcome).toBe('No Answer');
  expect(log(data[0]).length).toBe(1); expect(log(data[0])[0].by).toBe(ME); expect(log(data[0])[0].outcomeAt).toBeTruthy();
  await expect(tab(page, 'noans').locator('b')).toHaveText('2'); await expect(tab(page, 'first').locator('b')).toHaveText('0');
  await expect.poll(() => wa.length).toBe(1); expect(wa[0].lead_id).toBe(1);   // the Worker checks opt-out and the 24-hour window
});

test('call back needs a future time; interested → Qualified and the due callback is done; not interested → Lost, in two taps', async ({ page }) => {
  const { data } = await open(page);
  const sheet = id => page.evaluate(i => openCallSheet(i, 0), id);
  await sheet(2); await page.locator('#callSheet [data-o="Callback Requested"]').click();
  await page.locator('#kpWhen').fill(at(-3)); await page.locator('#csSave').click(); await expect(page.locator('#kpErr')).toContainText('future');
  const when = at(5); await page.locator('#kpWhen').fill(when); await page.locator('#csSave').click();
  await expect.poll(() => data[1].ReminderDate).toBe(when); await expect(tab(page, 'cb').locator('b')).toHaveText('3');
  await sheet(4); await page.locator('#callSheet [data-o="Interested"]').click(); await page.locator('#csSave').click();
  await expect.poll(() => data[3].TravelStatus).toBe('c_qualified');
  expect(data[3].ReminderDate).toBe(''); expect(data[3].TravelStatusBy).toBe(ME); await expect(tab(page, 'cb').locator('b')).toHaveText('2');
  await sheet(3); await page.locator('#callSheet [data-o="Not Interested"]').click(); await page.locator('#csSave').click();
  await expect.poll(() => data[2].Stage).toBe('lost'); await expect(tab(page, 'noans').locator('b')).toHaveText('0');
});

test('filters: stage, agent, date; other accounts keep the two-tab card', async ({ page }) => {
  await open(page);
  await page.locator('.kp-f').first().click(); await page.locator('#attn [data-f="stage"]').selectOption('quote_sent');
  expect(await page.locator('#attn .kp-tabs b').allTextContents()).toEqual(['0', '0', '0', '0', '1', '1']);
  await page.locator('#attn .kp-flt .kp-f').click(); await page.locator('#attn [data-f="from"]').fill(at(-10).slice(0, 10));
  await expect(tab(page, 'noans').locator('b')).toHaveText('0');
  const other = await page.context().browser().newPage(); await open(other, { kmc: false });   // another phone
  await expect(other.locator('#attnNew')).toHaveText(/\d/); await expect(other.locator('.kp-tabs')).toHaveCount(0);
});

test('phone Home: upcoming trips with money and shortcuts into KMC', async ({ page }) => {
  const day = at(24 * 5).slice(0, 10), kmc = { can: { money: true, record: true, passengers: true }, settings: { currency: 'INR' }, trips: [{ id: 3, name: 'Hampta <b>Pass' }],
    departures: [{ id: 7, trip_id: 3, code: 'HMP-1', depart_date: day, status: 'Confirmed', capacity: 12 }, { id: 8, trip_id: 3, code: 'OLD', depart_date: '2020-01-01' }, { id: 9, trip_id: 3, code: 'OFF', depart_date: day, status: 'Cancelled' }],
    totals: { departures: { 7: { passengers: 4, revenue: 100000, received: 60000, balance: 40000 } } } };
  const { errors } = await open(page); await page.route('**/kmc/data', r => r.fulfill({ json: kmc })); await page.evaluate(() => KmcPhone.trips(true));
  const t = page.locator('#kmcTrips .kh-t'); await expect(t).toHaveCount(1);
  for (const x of ['Hampta <b>Pass', 'in 5 days', '4/12 passengers', '₹60,000', '₹40,000']) await expect(t).toContainText(x);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(await page.locator('#kmcTrips [onclick]').evaluateAll(b => b.map(x => x.getAttribute('onclick').match(/kmc:([\w-]+)/)[1]))).toEqual(['do-pay', 'do-update', 'do-dues', 'do-pax', 'trips', 'dep-7', 'money-7']);
  expect(errors).toEqual([]);
});

test('No answer changes the tag in the open Chats list without a refresh', async ({ page }) => {
  const data = DATA();
  const LIST = [['new', 'New Enquiry', '#64748B'], ['not_reachable', 'Not Reachable', '#D97706']].map(([key, label, color]) => ({ key, label, color, icon: '', grp: 'gray', outcome: 'open' }));
  let version = 0;
  const rows = () => { const k = data[0].TravelStatus || 'new'; return [{ lead_id: 1, client_id: 9, channel: 'whatsapp', name: 'Older New', phone: '919800000001', conv_id: '501', inbox_id: '9', status: 'open', handover: 'No', labels: '', labels_key: ',', pinned: 0, unread_count: 0,
    last_message_id: 1, last_message_at: ago(1), last_message_preview: 'hello', last_message_dir: 'in', last_customer_at: ago(1), synced: 1, updated_at: ago(0), stage: 'new', board_stage: k, board_stage_label: LIST.find(s => s.key === k).label, board_stage_grp: 'gray' }]; };
  const chats = p => p.endsWith('/bootstrap') ? { version: 'v1', me: { email: ME }, travel: true, board_stages: LIST, agents: [], labels: [], inboxes: [], canned: [], settings: {}, views: [], macros: [] }
    : p.endsWith('/counts') ? { all: 1, by_stage: { [data[0].TravelStatus || 'new']: { whatsapp: 1, instagram: 0 } } } : p.endsWith('/list') ? { rows: rows(), cursor: null } : {};
  // In place before the page opens: the app loads Chats in the background as soon as it is idle.
  await open(page, { data, mock: (r, url, req) => {
    if (url.pathname.includes('/chats/v2/')) { r.fulfill({ json: chats(url.pathname) }); return true; }
    if (!/\/records$/.test(url.pathname) || req.method() !== 'PATCH') return false;
    // As the Worker does (kmc-crm.js kmcOnCallSaved): the saved outcome moves the stage.
    const b = req.postDataJSON(), l = data.find(x => x.Id === b.Id); Object.assign(l, b);
    if (b.CallLog && log(l)[0].outcome === 'No Answer') { l.TravelStatus = 'not_reachable'; version++; }
    r.fulfill({ json: { Id: b.Id } }); return true;
  } });
  await page.evaluate(() => go('chats'));
  const tag = page.frameLocator('#chatsFrame').locator('.contact .lbl.stg'); await expect(tag).toHaveText('New Enquiry');
  await expect.poll(() => page.evaluate(() => chatsReady)).toBe(true);
  // Stop the list's own 12-second refresh, so only the call can bring the new tag.
  await page.frames().find(f => f.url().includes('chats.html')).evaluate(() => { for (let i = 1; i < 9999; i++) clearInterval(i); });
  await page.evaluate(() => { go('home'); openCallSheet(1, 0); });
  await page.locator('#callSheet [data-o="No Answer"]').click(); await page.locator('#csSave').click();
  await expect.poll(() => version).toBe(1);
  await page.evaluate(() => go('chats'));
  await expect(tag).toHaveText('Not Reachable', { timeout: 4000 });
  expect(await page.evaluate(() => findLead(1).TravelStatus)).toBe('not_reachable');
});

test('a Lost customer marked Interested with another stage: Chats shows it at once and keeps it; a booked one stays booked', async ({ page }) => {
  const data = DATA(); Object.assign(data[0], { Stage: 'lost', TravelStatus: 'lost' });
  const LIST = [['c_qualified', 'Qualified', 'open'], ['quote_sent', 'Quotation Sent', 'open'], ['lost', 'Lost', 'lost']].map(([key, label, outcome]) => ({ key, label, color: '#2563EB', icon: '', grp: 'gray', outcome }));
  // The Worker's rule (chats-v2.js chatsV2BoardStage): a pipeline Stage of Lost wins over an open status.
  const key = () => data[0].Stage === 'lost' ? 'lost' : data[0].TravelStatus;
  const row = () => ({ lead_id: 1, client_id: 9, channel: 'whatsapp', name: 'Older New', phone: '919800000001', conv_id: '501', inbox_id: '9', status: 'open', handover: 'No', labels: '', labels_key: ',', pinned: 0, unread_count: 0,
    last_message_id: 1, last_message_at: ago(1), last_message_preview: 'hello', last_message_dir: 'in', last_customer_at: ago(1), synced: 1, updated_at: ago(0), stage: data[0].Stage, travel_status: data[0].TravelStatus, board_stage: key(), board_stage_label: LIST.find(s => s.key === key()).label, board_stage_grp: 'gray' });
  const { patches } = await open(page, { data, mock: (r, url) => {
    if (!url.pathname.includes('/chats/v2/')) return false;
    const p = url.pathname;
    r.fulfill({ json: p.endsWith('/bootstrap') ? { version: 'v1', me: { email: ME }, travel: true, board_stages: LIST, agents: [], labels: [], inboxes: [], canned: [], settings: {}, views: [], macros: [] }
      : p.endsWith('/counts') ? { all: 1, by_stage: { [key()]: { whatsapp: 1, instagram: 0 } } } : p.endsWith('/list') ? { rows: [row()], cursor: null } : p.endsWith('/thread') ? { messages: [], conversation: row() } : {} });
    return true;
  } });
  await page.evaluate(() => go('chats'));
  const chats = page.frameLocator('#chatsFrame'), tag = chats.locator('.contact .lbl.stg'); await expect(tag).toHaveText('Lost');
  await chats.locator('.contact').first().click();
  await page.evaluate(() => openCallSheet(1, 0));
  await page.locator('#callSheet [data-o="Interested"]').click(); await page.locator('#kpStage').selectOption('quote_sent'); await page.locator('#csSave').click();
  await expect(tag).toHaveText('Quotation Sent', { timeout: 4000 });
  expect(data[0].Stage).toBe('new');
  await page.evaluate(() => openLeadSheet(findLead(1))); await expect(page.locator('#leadSheet')).toContainText('Quotation Sent');
  await page.evaluate(() => { closeSheets(); openCallSheet(7, 0); });
  await page.locator('#callSheet [data-o="Interested"]').click(); await expect(page.locator('#kpStage')).toHaveValue('booking_closed'); await page.locator('#csSave').click();
  await expect.poll(() => patches.filter(p => p.Id === 7).length).toBeGreaterThan(0);
  expect(data[6].Stage).toBe('won'); expect(data[6].TravelStatus).toBe('booking_closed');
});

const OUTCOMES = page => page.locator('#callSheet .oc button').evaluateAll(b => b.map(x => x.dataset.o));
test('Interested and Not Interested are always there: the KMC script arriving late, or never', async ({ page }) => {
  let block = true;
  const data = DATA(); await open(page, { data, noScript: () => block }).catch(() => {});   // no KMC list on Home without its script
  await expect.poll(() => page.evaluate(() => allLeads.length)).toBe(8);
  await page.evaluate(() => openCallSheet(1, 0));
  await expect(page.locator('#callSheet h2')).toHaveText('How did the call go?');
  expect(await OUTCOMES(page)).toEqual(expect.arrayContaining(['Interested', 'Not Interested', 'Answered', 'No Answer', 'Voicemail', 'Callback Requested']));
  await page.locator('#callSheet [data-o="Not Interested"]').click(); await page.locator('#csSave').click();
  await expect.poll(() => data[0].CallLog && log(data[0])[0].outcome).toBe('Not Interested');
  block = false; await page.evaluate(() => openCallSheet(2, 0));
  await expect(page.locator('#callSheet h2')).toHaveText('What happened?');
  expect(await OUTCOMES(page)).toEqual(expect.arrayContaining(['Interested', 'Not Interested']));
  await expect(page.locator('.kp-tabs')).toBeVisible();
});
test('a sign-in reply without the KMC setting keeps the KMC call sheet; another choice removes it', async ({ page }) => {
  let client = { custom_dashboard: 'kmc' };
  await open(page, { mock: (r, url) => { if (url.pathname !== '/session/me') return false; r.fulfill({ json: { email: ME, client: { authentik_email: ME, client_name: 'KMC', industry: 'travel', ...client } } }); return true; } });
  const again = async c => { client = c; await page.reload(); await expect.poll(() => page.evaluate(() => meLoaded && allLeads.length)).toBe(8); await page.evaluate(() => openCallSheet(1, 0)); };
  await expect.poll(() => page.evaluate(() => !!localStorage.getItem('lv_m_kmc_stages_9'))).toBe(true);
  await again({});
  await expect(page.locator('#callSheet h2')).toHaveText('What happened?');
  expect(await OUTCOMES(page)).toEqual(['Interested', 'Not Interested', 'No Answer', 'Callback Requested', 'Answered']);
  await again({ custom_dashboard: '' });
  expect(await OUTCOMES(page)).toEqual(['Answered', 'No Answer', 'Voicemail', 'Callback Requested']);
});
test('other accounts keep the four call outcomes', async ({ page }) => {
  await open(page, { kmc: false }); await page.evaluate(() => openCallSheet(1, 0));
  expect(await OUTCOMES(page)).toEqual(['Answered', 'No Answer', 'Voicemail', 'Callback Requested']);
});
