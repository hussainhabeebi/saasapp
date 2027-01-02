// Flight Lead CRM (frontend/flight-crm.html + flight-crm.js): the white-label WhatsApp enquiry CRM
// a client gets when Leadvyne Admin sets its Custom dashboard to 'flight-crm'. Every request is
// mocked: the session, the Leads table, the WhatsApp numbers and their staff, chat and follow-ups.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pageUrl = 'file://' + path.resolve(__dirname, '../flight-crm.html');
const WORKER = 'https://leadvyne-api-proxy.leadvyne.workers.dev';
const OWNER = 'owner@zamra.example';
const STAFF1 = 'staff1@zamra.example';
const STAFF2 = 'staff2@zamra.example';
const now = new Date().toISOString();

function client(extra = {}) {
  return {
    Id: 7, client_name: 'Zamra Travels', industry: 'travel', authentik_email: OWNER, brand_color: '#0f766e',
    team_emails: `${STAFF1},${STAFF2}`, team_names: JSON.stringify({ [STAFF1]: 'Staff 1', [STAFF2]: 'Staff 2' }),
    team_permissions: '{}', custom_dashboard: 'flight-crm', ...extra,
  };
}
const LEADS = [
  { Id: 1, Name: 'Mohammed', Phone: '919800000001', Owner: STAFF1, InboxId: '11', Date: now, LastMsgAt: now, TravelRoute: 'Kozhikode → Jeddah', Stage: 'new' },
  { Id: 2, Name: 'Fathima', Phone: '919800000002', Owner: STAFF2, InboxId: '12', Date: now, LastMsgAt: now, TravelRoute: 'Kochi → Dubai', TravelStatus: 'quote_sent', QuoteSentTotal: 21000, Stage: 'new' },
  { Id: 3, Name: 'Rashid', Phone: '919800000003', Owner: STAFF1, InboxId: '11', Date: now, LastMsgAt: now, Destination: 'Doha', Stage: 'won' },
];
const COLS = ['Id', 'Name', 'Phone', 'Owner', 'InboxId', 'Date', 'LastMsgAt', 'Stage', 'Destination', 'TravelRoute', 'TravelStatus', 'QuoteSentTotal', 'DealValue', 'PaxCount'];

async function boot(page, { me = OWNER, clientExtra = {} } = {}) {
  const calls = [];
  const leads = JSON.parse(JSON.stringify(LEADS));
  const cols = new Set(COLS);
  await page.addInitScript(({ me }) => { localStorage.setItem('lv_session', 't'); localStorage.setItem('lv_me_email', me); }, { me });
  await page.route('**/*', async (route) => {
    const req = route.request(); const url = req.url(); const m = req.method();
    if (url.startsWith('file://')) return route.continue();
    if (!url.startsWith(WORKER)) return route.abort();
    const p = url.slice(WORKER.length);
    const body = req.postData() ? JSON.parse(req.postData()) : null;
    calls.push({ m, p, body });
    if (p === '/session/me') return route.fulfill({ json: { client_id: '7', client: client(clientExtra), email: me } });
    if (p.startsWith('/travel-crm/numbers')) return route.fulfill({ json: { ok: true, numbers: [{ inbox_id: '11', name: 'Zamra 1', phone: '919000000011' }, { inbox_id: '12', name: 'Zamra 2', phone: '919000000012' }, { inbox_id: '13', name: 'Zamra 3', phone: '919000000013' }] } });
    if (p.startsWith('/channels/inbox-assignments')) return route.fulfill({ json: { ok: true, assignments: [{ inbox_id: 11, assigned_email: STAFF1 }, { inbox_id: 12, assigned_email: STAFF2 }] } });
    if (p.startsWith('/travel-insights/followups')) return route.fulfill({ json: { ok: true, followup: { id: 55 } } });
    if (p.startsWith('/chats/v2/thread')) return route.fulfill({ json: { messages: [
      { id: 1, role: 'user', content: 'Need ticket Calicut to Jeddah 20 Dec, 2 adults', ts: now },
      { id: 2, role: 'agent', content: 'Fare ₹18,500 per person', ts: now, sender_name: 'Staff 1' },
    ], has_more: false } });
    if (p.startsWith('/chat/send')) return route.fulfill({ json: { ok: true } });
    if (p.startsWith('/nocodb/api/v2/meta/tables/')) {
      if (m === 'POST') { cols.add(body.title); return route.fulfill({ json: {} }); }
      return route.fulfill({ json: { columns: [...cols].map(title => ({ title })) } });
    }
    const one = /\/nocodb\/api\/v2\/tables\/[^/]+\/records\/(\d+)/.exec(p);
    if (one) return route.fulfill({ json: leads.find(l => String(l.Id) === one[1]) || {} });
    if (p.startsWith('/nocodb/api/v2/tables/')) {
      if (m === 'PATCH') { const l = leads.find(x => x.Id === body.Id); if (l) Object.assign(l, body); return route.fulfill({ json: { Id: body.Id } }); }
      if (m === 'POST') { const row = { ...body, Id: 99 }; leads.push(row); return route.fulfill({ json: { Id: 99 } }); }
      const visible = me === OWNER ? leads : leads.filter(l => l.Owner === me);
      return route.fulfill({ json: { list: visible, pageInfo: { isLastPage: true } } });
    }
    return route.fulfill({ status: 404, json: { error: 'not mocked' } });
  });
  await page.goto(pageUrl);
  await expect(page.locator('#app')).toBeVisible();
  await page.waitForFunction(() => leads.length > 0);                // openLead() does nothing until they are in
  return { calls, leads };
}

test('white-label dashboard: client brand, KPIs, staff and sector counts', async ({ page }) => {
  await boot(page);
  await expect(page).toHaveTitle(/Zamra Travels/);
  await expect(page.locator('#brand')).toContainText('ZAMRA TRAVELS');
  await expect(page.locator('body')).not.toContainText('Leadvyne');
  await expect(page.locator('#kpis .kpi').first()).toContainText('3');
  await expect(page.locator('#dashStaff')).toContainText('Staff 1');
  await expect(page.locator('#dashStaff')).toContainText('Staff 2');
  await expect(page.locator('#dashSectors')).toContainText('Saudi Arabia');
  await expect(page.locator('#dashNumbers')).toContainText('Number 1');
  // Brand colour from the client record
  const accent = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim());
  expect(accent).toBe('#0f766e');
});

test('leads: sector categories filter the list; lead IDs use the prefix', async ({ page }) => {
  await boot(page);
  await page.click('#sideNav [data-page="leads"]');
  await expect(page.locator('#leadsBody tr')).toHaveCount(3);
  await expect(page.locator('#leadsBody')).toContainText('ZL10001');
  await page.click('#leadSectors [data-s="uae"]');
  await expect(page.locator('#leadsBody tr')).toHaveCount(1);
  await expect(page.locator('#leadsBody')).toContainText('Fathima');
  await page.click('#leadSectors [data-s="qatar"]');
  await expect(page.locator('#leadsBody')).toContainText('Rashid');
  await expect(page.locator('#leadsBody')).toContainText('Booked');
});

test('lead record: quote a fare → saved with status history, audit and dashboard mirror', async ({ page }) => {
  const { calls } = await boot(page);
  await page.click('#sideNav [data-page="leads"]');
  await page.click('#leadsBody tr:has-text("Mohammed")');
  await expect(page.locator('#drawer')).toHaveClass(/show/);
  await page.fill('#dDepart', '2026-12-20');
  await page.fill('#dAd', '2');
  await page.fill('#dFare', '18500');
  await page.locator('#dFare').blur();
  await expect(page.locator('#dStatus')).toHaveValue('quoted');
  await page.selectOption('#dStatus', 'followup');
  await page.fill('#dFuNote', 'Customer will confirm');
  await page.click('#btnDrSave');
  await expect(page.locator('#toasts')).toContainText('Saved');
  const patch = calls.filter(c => c.m === 'PATCH' && c.body?.Id === 1).pop().body;
  const enq = JSON.parse(patch.FcEnquiries);
  expect(enq).toHaveLength(1);
  expect(enq[0]).toMatchObject({ status: 'followup', fare: 18500, adults: 2, depart: '2026-12-20', sector: 'saudi', followNote: 'Customer will confirm', fuId: 55 });
  expect(enq[0].statusLog.at(-1)).toMatchObject({ from: 'new', to: 'followup', by: OWNER });
  expect(patch.TravelStatus).toBe('follow_up_pending');
  expect(patch.TravelFollowUpAt).toBe(enq[0].followUp);
  const audit = JSON.parse(patch.FcAudit);
  expect(audit.map(a => a.detail).join('\n')).toContain('Quoted amount — → ₹18,500');
  expect(audit.some(a => a.act === 'status')).toBe(true);
  // Server reminder (push + email) booked for the follow-up date
  expect(calls.some(c => c.m === 'POST' && c.p === '/travel-insights/followups' && c.body.lead_id === 1 && c.body.assignee === STAFF1)).toBe(true);
});

test('reassigning a lead is kept in the assignment history', async ({ page }) => {
  const { calls } = await boot(page);
  await page.evaluate(() => openLead(1));
  await page.selectOption('#dOwner', STAFF2);
  await page.click('#btnDrSave');
  await expect(page.locator('#toasts')).toContainText('Saved');
  const patch = calls.filter(c => c.m === 'PATCH' && c.body?.Id === 1).pop().body;
  expect(patch.Owner).toBe(STAFF2);
  expect(JSON.parse(patch.FcAudit)[0]).toMatchObject({ act: 'assign', detail: 'Assigned staff Staff 1 → Staff 2' });
  await page.click('.dr-tabs [data-pane="history"]');
  await expect(page.locator('#pane-history')).toContainText('Staff 1 → Staff 2');
});

test('lost needs a reason; a returning customer gets a new enquiry without losing the old one', async ({ page }) => {
  const { calls } = await boot(page);
  await page.evaluate(() => openLead(1));
  await page.selectOption('#dStatus', 'lost');
  await page.click('#btnDrSave');
  await expect(page.locator('#toasts')).toContainText('lost');
  await page.selectOption('#dLost', 'Price too high');
  await page.click('#btnDrSave');
  await expect(page.locator('#toasts')).toContainText('Saved');
  let patch = calls.filter(c => c.m === 'PATCH' && c.body?.Id === 1).pop().body;
  expect(patch.Stage).toBe('lost');
  expect(patch.TravelLostReason).toBe('Price too high');
  await page.click('#enqBar [data-new]');
  await expect(page.locator('#enqBar button')).toHaveCount(3);
  patch = calls.filter(c => c.m === 'PATCH' && c.body?.Id === 1).pop().body;
  const enq = JSON.parse(patch.FcEnquiries);
  expect(enq.map(e => e.status)).toEqual(['lost', 'new']);
  expect(patch.Stage).toBe('new');
});

test('chat tab: history linked to the lead; sending fare details marks it quoted', async ({ page }) => {
  const { calls } = await boot(page);
  await page.evaluate(() => openLead(1));
  await page.fill('#dFare', '18500');
  await page.click('.dr-tabs [data-pane="chat"]');
  await expect(page.locator('#thread')).toContainText('Need ticket Calicut to Jeddah');
  await expect(page.locator('#chatSum')).toContainText('First message');
  await page.click('#qFare');
  await expect(page.locator('#msgBox')).toHaveValue(/Fare: \*₹18,500\*/);
  await page.click('#btnSend');
  await expect(page.locator('#toasts')).toContainText('Sent on WhatsApp');
  expect(calls.some(c => c.p === '/chat/send' && c.body.lead_id === 1 && c.body.inbox_id === '11')).toBe(true);
  const patch = calls.filter(c => c.m === 'PATCH' && c.body?.Id === 1).pop().body;
  const enq = JSON.parse(patch.FcEnquiries)[0];
  expect(enq.status).toBe('quoted');
  expect(enq.sent[0].kind).toBe('fare');
});

test('staff login sees only their own leads; no settings', async ({ page }) => {
  await boot(page, { me: STAFF1 });
  await expect(page.locator('#navSettings')).toBeHidden();
  await page.click('#sideNav [data-page="leads"]');
  await expect(page.locator('#leadsBody tr')).toHaveCount(2);
  await expect(page.locator('#leadsBody')).not.toContainText('Fathima');
});

test('reports export CSV and follow-ups list overdue reminders', async ({ page }) => {
  const { leads } = await boot(page);
  const past = new Date(Date.now() - 3 * 864e5).toISOString().slice(0, 10);
  await page.evaluate((past) => {
    const l = findLead(2); delete l._enqs;
    l.FcEnquiries = JSON.stringify([{ id: 'x1', seq: 1, createdAt: new Date().toISOString(), sector: 'uae', from: 'Kochi (COK)', to: 'Dubai (DXB)', fare: 21000, status: 'followup', followUp: past, followNote: 'Will confirm', statusLog: [], fares: [], sent: [] }]);
    render();
  }, past);
  await expect(page.locator('#bellDot')).toHaveText('1');
  await page.click('#sideNav [data-page="followups"]');
  await expect(page.locator('#fuWrap')).toContainText('Overdue');
  await expect(page.locator('#fuWrap')).toContainText('Fathima');
  await page.click('#sideNav [data-page="reports"]');
  await page.click('#reportTabs [data-r="sector"]');
  await expect(page.locator('#reportCard')).toContainText('Saudi Arabia');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#btnExportReport')]);
  expect(dl.suggestedFilename()).toMatch(/^sector-report-.*\.csv$/);
  expect(leads.length).toBe(3);
});

test('travel agency modules and the inbox open inside the CRM and link back to the lead', async ({ page }) => {
  await boot(page, { clientExtra: { ta_enabled: 'Yes' } });
  // Grouped sidebar: CRM pages beside the travel agency modules.
  for (const p of ['inbox', 'trips', 'quotes', 'live', 'travellers', 'packages', 'visas', 'finance', 'accounts'])
    await expect(page.locator(`#sideNav [data-page="${p}"]`)).toHaveCount(1);
  await expect(page.locator('#sideNav [data-page="umrahops"]')).toHaveCount(0); // module switched off
  await page.click('#sideNav [data-page="trips"]');
  await expect(page.locator('#frames iframe.on')).toHaveAttribute('src', /travel-agency\.html\?client=7&token=t&embed=1&fcframe=1&shell=travel&tab=bookings/);
  await expect(page.locator('#pageTitle')).toHaveText('Trips & Bookings');
  // A lead record opens its WhatsApp chat in the inbox frame.
  await page.evaluate(() => openLead(1));
  await page.click('#drActs [data-act="inbox"]');
  await expect(page.locator('#frames iframe.on')).toHaveAttribute('src', /chats\.html\?client=7&token=t&embed=1&fcframe=1&skin=travel/);
  await expect(page.locator('#frames iframe')).toHaveCount(2);           // the trips frame is kept alive
  // "Open lead" from a module opens this CRM's lead record.
  const chats = page.frames().find(f => /chats\.html/.test(f.url()));
  await chats.evaluate(() => parent.postMessage({ source: 'lv-chats', type: 'openLead', leadId: 2 }, '*'));
  await expect(page.locator('#drawer')).toBeVisible();
  await expect(page.locator('#drTop')).toContainText('Fathima');
});

test('staff without travel agency access do not get the modules', async ({ page }) => {
  await boot(page, { me: STAFF1, clientExtra: { ta_enabled: 'Yes', team_permissions: JSON.stringify({ [STAFF1]: { leads: 'write', modules: ['chats'] } }) } });
  await expect(page.locator('#sideNav [data-page="inbox"]')).toHaveCount(1);
  await expect(page.locator('#sideNav [data-page="trips"]')).toHaveCount(0);
});

test('second visit opens from the device copy before the server answers', async ({ page }) => {
  await boot(page);
  await page.waitForTimeout(1800);                                   // device copy saved
  let slow = true;
  await page.route(WORKER + '/session/me', async (route) => { if (slow) await new Promise(r => setTimeout(r, 6000)); route.fallback(); });
  await page.reload();
  await page.click('#sideNav [data-page="leads"]', { timeout: 3000 });
  await expect(page.locator('#leadsBody')).toContainText('Mohammed', { timeout: 3000 });
  slow = false;
});

test('offline: opens from the device copy, with the chat saved on this device', async ({ page, context }) => {
  await boot(page);
  await page.evaluate(() => openLead(1));
  await page.click('.dr-tabs [data-pane="chat"]');
  await expect(page.locator('#thread')).toContainText('Need ticket Calicut to Jeddah');
  await page.waitForTimeout(1500);                                   // device copy saved
  await context.setOffline(true);
  await page.route(WORKER + '/**', route => route.abort('internetdisconnected'));
  await page.reload().catch(() => {});
  if (!(await page.locator('#app').isVisible())) test.skip(true, 'file:// page cannot reload offline in this browser');
  await expect(page.locator('#loadBanner')).toContainText('Offline');
  await page.evaluate(() => openLead(1));
  await page.click('.dr-tabs [data-pane="chat"]');
  await expect(page.locator('#thread')).toContainText('Need ticket Calicut to Jeddah');
  await expect(page.locator('#drTop')).toContainText('Mohammed');
});

test('left menu folds to an icon rail on Leads / Inbox and stays full on the Dashboard; ☰ keeps it open', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 800 });
  await boot(page, { clientExtra: { ta_enabled: 'Yes' } });
  const aside = page.locator('aside');
  await expect(page.locator('#app')).not.toHaveClass(/mini/);
  await page.click('#sideNav [data-page="leads"]');
  await expect(page.locator('#app')).toHaveClass(/mini/);
  await page.mouse.move(900, 400);
  await expect.poll(async () => (await aside.boundingBox()).width).toBeLessThan(80);
  await page.click('#sideNav [data-page="inbox"]');                  // still usable as a rail
  await expect(page.locator('#app')).toHaveClass(/mini/);
  await page.mouse.move(900, 400); await page.hover('aside');        // resting on the rail opens it over the page
  await expect.poll(async () => (await aside.boundingBox()).width).toBeGreaterThan(200);
  await page.click('#sideNav [data-page="dashboard"]');
  await expect(page.locator('#app')).not.toHaveClass(/mini/);
  await page.click('#sideNav [data-page="leads"]');
  await page.click('#btnMenu');                                       // keep it open
  await expect(page.locator('#app')).not.toHaveClass(/mini/);
  await page.click('#sideNav [data-page="pipeline"]');
  await expect(page.locator('#app')).not.toHaveClass(/mini/);
  await page.click('#btnMenu');                                       // back to auto
  await expect(page.locator('#app')).toHaveClass(/mini/);
});

test('dashboard skin: an admin switches the account to Classic from CRM Settings', async ({ page }) => {
  await boot(page);
  await page.click('#sideNav [data-page="settings"]');
  await page.click('#btnSkin');
  await expect(page.locator('.lvsk-card.on')).toContainText('Flight Lead CRM');
  await expect(page.locator('.lvsk')).not.toContainText('Leadvyne');
  await page.click('.lvsk-card[data-k=""]');
  await page.route(WORKER + '/dashboard-skin', route => route.fulfill({ json: { ok: true, skin: '' } }));
  const nav = page.waitForURL(/dashboard\.html/);
  await page.click('.lvsk [data-save]');
  await nav;
});

test('a login whose account skin is Classic is sent to the Classic dashboard', async ({ page }) => {
  await page.addInitScript(() => { localStorage.setItem('lv_session', 't'); localStorage.setItem('lv_me_email', 'owner@zamra.example'); });
  await page.route('**/*', route => {
    const url = route.request().url();
    if (url.startsWith('file://')) return route.continue();
    if (url.startsWith(WORKER + '/session/me')) return route.fulfill({ json: { client_id: '7', client: client({ custom_dashboard: '' }), email: 'owner@zamra.example' } });
    return route.fulfill({ json: { list: [], pageInfo: { isLastPage: true } } });
  });
  const nav = page.waitForURL(/dashboard\.html/);
  await page.goto(pageUrl);
  await nav;
});

test('working in the inbox folds the left menu even when ☰ keeps it open', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 800 });
  await boot(page, { clientExtra: { ta_enabled: 'Yes' } });
  await page.click('#sideNav [data-page="inbox"]');
  await page.click('#btnMenu');                                       // keep it open
  await expect(page.locator('#app')).not.toHaveClass(/mini/);
  await page.mouse.move(900, 400);
  await page.evaluate(() => { const f = document.querySelector('#frames iframe.on'); window.dispatchEvent(new Event('blur')); f.focus(); window.dispatchEvent(new Event('blur')); });
  await expect(page.locator('#app')).toHaveClass(/mini/);
  await page.click('#btnMenu');                                       // ☰ brings it back
  await expect(page.locator('#app')).not.toHaveClass(/mini/);
  await page.evaluate(() => openLead(1));
  await page.click('.dr-tabs [data-pane="chat"]');
  await page.fill('#msgBox', 'Hello');
  await expect(page.locator('#app')).toHaveClass(/mini/);
});

test('live updates: a module not on screen refreshes at once; the one on screen waits while it is in use', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 800 });
  await boot(page, { clientExtra: { ta_enabled: 'Yes' } });
  await page.click('#sideNav [data-page="live"]');
  const live = page.locator('#frames iframe[data-key="live"]');
  await expect(live).toHaveCount(1);
  await page.click('#sideNav [data-page="leads"]');           // live flights now off screen
  const src = await live.getAttribute('src');
  await page.evaluate(() => { window._reloads = 0; const f = document.querySelector('#frames iframe[data-key="live"]'); f.addEventListener('load', () => window._reloads++); });
  await page.evaluate((u) => dataChanged(new URL(u, location.href).href), src);
  await expect.poll(() => page.evaluate(() => window._reloads), { timeout: 5000 }).toBe(1);

  await page.click('#sideNav [data-page="live"]');            // on screen and just used
  await page.evaluate(() => { document.querySelector('#frames iframe[data-key="live"]')._lastAct = Date.now(); });
  await page.evaluate((u) => dataChanged(new URL(u, location.href).href), src);
  await page.waitForTimeout(2500);
  expect(await page.evaluate(() => window._reloads)).toBe(1);   // held back
});

test('General Settings: the dashboard settings pages open inside the CRM, next to CRM Settings', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 800 });
  const { calls } = await boot(page, { clientExtra: { ta_enabled: 'Yes' } });
  await expect(page.locator('#sideNav [data-page="settings"]')).toContainText('CRM Settings');
  await page.click('#sideNav [data-page="gensettings"]');
  await expect(page.locator('#pageTitle')).toHaveText('General Settings');
  const f = page.frameLocator('#frames iframe.on');
  await expect(f.locator('#pageSettings .s-nav')).toContainText('Business Profile');
  for (const id of ['#hdr', '#desktopNav', '#travelNav', '#gate', '#bottomNav']) await expect(f.locator(id)).toBeHidden();
  await f.locator('#pageSettings .s-nav [data-subpage="usermanagement"]').click();
  await expect(f.locator('#pageUsermanagement')).toBeVisible();
  // CRM Settings keeps its own page, and its shortcuts open the matching general page.
  const before = calls.filter(c => c.p === '/session/me').length;
  await page.click('#sideNav [data-page="settings"]');
  await expect(page.locator('#sPrefix')).toBeVisible();
  await expect.poll(() => calls.filter(c => c.p === '/session/me').length).toBeGreaterThan(before);
  await page.click('#page-settings .chip[data-gset="channels"]');
  await expect(f.locator('#pageChannels')).toBeVisible();
  // A link to a page outside Settings is opened by the CRM.
  await page.frames().find(x => x.url().includes('setonly=1')).evaluate(() => navigate('leads'));
  await expect(page.locator('#page-leads')).toBeVisible();
});

test('General Settings that cannot load never signs the CRM out', async ({ page }) => {
  await boot(page);
  await page.route(WORKER + '/session/me', route => route.abort());
  await page.click('#sideNav [data-page="gensettings"]');
  await expect(page.frameLocator('#frames iframe.on').locator('#setonlyFail')).toContainText('Could not open Settings');
  expect(await page.evaluate(() => localStorage.getItem('lv_session'))).toBe('t');
});

test('staff see neither settings page', async ({ page }) => {
  await boot(page, { me: STAFF1 });
  await expect(page.locator('#sideNav [data-page="leads"]')).toBeVisible();
  await expect(page.locator('#sideNav [data-page="settings"]')).toHaveCount(0);
  await expect(page.locator('#sideNav [data-page="gensettings"]')).toHaveCount(0);
});

test('number labels: typing survives a refresh, saving them shows them in the CRM and in the open Inbox', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 800 });
  const { calls } = await boot(page, { clientExtra: { ta_enabled: 'Yes' } });
  await page.click('#sideNav [data-page="inbox"]');
  const chats = () => page.frames().find(f => f.url().includes('chats.html'));
  await expect.poll(() => chats()?.evaluate(() => typeof numLabel === 'function' && !!clientRecord.Id).catch(() => false)).toBe(true);
  await page.click('#sideNav [data-page="settings"]');
  await page.fill('[data-numlabel="11"]', 'Shahal 1');
  await page.evaluate(() => render());                                // what a background refresh does
  await expect(page.locator('[data-numlabel="11"]')).toHaveValue('Shahal 1');
  await expect(page.locator('.set-unsaved').first()).toBeVisible();
  await page.click('#btnSaveNumbers');
  await expect(page.locator('#sNumbers .num-badge').first()).toContainText('Shahal 1');
  await expect(page.locator('.set-unsaved').first()).toBeHidden();
  const saved = calls.find(c => c.m === 'PATCH' && c.body?.flight_crm_config);
  expect(JSON.parse(saved.body.flight_crm_config).numbers).toEqual({ 11: { label: 'Shahal 1' } });
  await expect.poll(() => chats().evaluate(() => fltInboxLabel({ id: '11', name: 'Zamra 1', phone: '+919000000011' }))).toBe('Shahal 1 · +919000000011');
  expect(await chats().evaluate(() => wnShort({ inbox_id: '11', name: 'Zamra 1', phone: '919000000011' }))).toBe('Shahal 1');
});
