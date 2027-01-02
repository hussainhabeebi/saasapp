// Travel workspace → 📌 Status Board (frontend/travel-status.js). Same hermetic file:// setup as
// travel-view.spec.js; the Worker's NocoDB passthrough is stubbed so status saves can be checked.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dashboardUrl = 'file://' + path.resolve(__dirname, '../dashboard.html');
const WORKER = 'https://leadvyne-api-proxy.leadvyne.workers.dev';
const OWNER = 'boss@example.com';
const STAFF = 'rep@example.com';

function iso(offsetDays) {
  const d = new Date(); d.setDate(d.getDate() + offsetDays);
  return d.toISOString().slice(0, 10);
}

async function boot(page, me = OWNER, saveStatus = 200) {
  const patches = [];
  const fieldsAdded = [];
  await page.route('**/*', async (route) => {
    const req = route.request();
    const url = req.url();
    if (url.startsWith('file://')) return route.continue();
    if (url.startsWith(WORKER + '/nocodb/api/v2/meta/tables/')) {
      if (req.method() === 'POST') { fieldsAdded.push(JSON.parse(req.postData()).title); return route.fulfill({ json: {} }); }
      return route.fulfill({ json: { columns: [{ title: 'Name' }] } });
    }
    if (url.startsWith(WORKER + '/nocodb/api/v2/tables/') && req.method() === 'PATCH') {
      patches.push(JSON.parse(req.postData()));
      return route.fulfill({ status: saveStatus, json: saveStatus === 200 ? { Id: 1 } : { msg: 'nope' } });
    }
    return route.abort();
  });
  await page.goto(dashboardUrl, { waitUntil: 'domcontentloaded' });
  await page.evaluate(({ OWNER, STAFF, me, yesterday }) => {
    document.getElementById('app').classList.add('show');
    document.getElementById('gate')?.style.setProperty('display', 'none');
    try { localStorage.removeItem('lv_travel_view_7'); } catch (e) {}
    const now = new Date().toISOString();
    // @ts-ignore
    clientId = 7; myEmail = me; sessionToken = 't';
    // @ts-ignore
    clientRecord = { industry: 'travel', ta_enabled: 'No', authentik_email: OWNER, team_emails: STAFF, team_names: JSON.stringify({ [STAFF]: 'Rita' }) };
    // @ts-ignore
    allLeads = [
      { Id: 1, Name: 'Asha', Phone: '911', Owner: STAFF, Date: now, Stage: 'new', ServiceCategory: 'Visa' },
      { Id: 2, Name: 'Ravi', Phone: '912', Owner: STAFF, Date: now, Stage: 'new', CallLog: JSON.stringify([{ outcome: 'Answered', at: now }]) },
      { Id: 3, Name: 'Meera', Phone: '913', Owner: OWNER, Date: now, Stage: 'new', TravelStatus: 'follow_up_pending', TravelFollowUpAt: yesterday },
      { Id: 4, Name: 'John', Phone: '914', Owner: '', Date: now, Stage: 'new', TravelStatus: 'booking_closed', ServiceCategory: 'Umrah and Hajj' },
    ];
    // @ts-ignore
    applyTheme('travel');
  }, { OWNER, STAFF, me, yesterday: iso(-1) });
  return { patches, fieldsAdded };
}

const tileCount = (page, label) => page.locator('.ts-tile', { hasText: label }).locator('.n');
const boardRow = (page, id) => page.locator(`#tsBody .tsb-row[data-lead="${id}"]`);
// The status pill opens the picker; "Follow up pending" goes on to its date step (Tomorrow = default).
async function pick(page, id, key) {
  await boardRow(page, id).locator('.tsb-pill').click();
  await page.locator(`#tsbSheet .tsb-opt[data-status="${key}"]`).click();
  if (key === 'follow_up_pending') await page.locator('#tsbSheet .tsb-dates button[data-days="1"]').click();
  if (key === 'booking_not_done' || key === 'cancelled') await page.locator('#tsbSheet [data-skip]').click();
  await expect(page.locator('#tsbSheet')).toHaveCount(0);
}

test('status board counts every status, with auto statuses before anyone marks one', async ({ page }) => {
  await boot(page);
  await page.locator('#travelNav .dnGroup:has([data-page="tvstatus"]) .dnGroupBtn').hover(); // inside the Sales / Operations dropdown
  await page.locator('#travelNav .dnTab[data-page="tvstatus"]').click();
  await expect(page.locator('#pageTvstatus')).toBeVisible();
  await expect(page.locator('#tsBody .tsb-group[data-group=""] .n')).toHaveText('4');
  await expect(tileCount(page, 'New inquiry')).toHaveText('1');        // Asha — no calls
  await expect(tileCount(page, 'First call done')).toHaveText('1');    // Ravi — derived from CallLog
  await expect(tileCount(page, 'Follow up pending')).toHaveText('1');
  await expect(tileCount(page, 'Booking closed')).toHaveText('1');
  await expect(tileCount(page, 'Follow-ups due')).toHaveText('1');
  await expect(boardRow(page, 2)).toContainText('auto');
  await expect(boardRow(page, 3).locator('.tsb-fu.overdue')).toBeVisible();
  // Overdue follow-ups sort to the top.
  await expect(page.locator('#tsBody .tsb-row').first()).toHaveAttribute('data-lead', '3');
  await page.locator('.ts-tile', { hasText: 'Booking closed' }).click();
  await expect(page.locator('#tsBody .tsb-row')).toHaveCount(1);
  await expect(page.locator('#tsBody .tsb-row')).toContainText('John');
});

test('marking a status saves it to the lead with who and when', async ({ page }) => {
  const { patches, fieldsAdded } = await boot(page);
  // @ts-ignore
  await page.evaluate(() => navigate('tvstatus'));
  await pick(page, 1, 'first_call');
  await expect.poll(() => patches.length).toBe(1);
  expect(patches[0]).toMatchObject({ Id: 1, TravelStatus: 'first_call', TravelStatusBy: OWNER });
  expect(patches[0].TravelStatusAt).toBeTruthy();
  expect(fieldsAdded).toEqual(['TravelStatus', 'TravelFollowUpAt', 'TravelStatusAt', 'TravelStatusBy', 'TravelStatusLog', 'TravelLostReason']);
  await expect(tileCount(page, 'First call done')).toHaveText('2');
  await expect(boardRow(page, 1)).not.toContainText('auto');
});

test('follow up pending defaults to tomorrow and the date can be changed', async ({ page }) => {
  const { patches } = await boot(page);
  // @ts-ignore
  await page.evaluate(() => navigate('tvstatus'));
  await pick(page, 2, 'follow_up_pending');
  await expect.poll(() => patches.length).toBe(1);
  expect(patches[0]).toMatchObject({ Id: 2, TravelStatus: 'follow_up_pending', TravelFollowUpAt: iso(1) });
  await boardRow(page, 2).locator('.tsb-fu').click();
  await page.locator('#tsbSheet .tsb-dates button[data-days="0"]').click();
  await expect.poll(() => patches.length).toBe(2);
  expect(patches[1]).toMatchObject({ Id: 2, TravelFollowUpAt: iso(0) });
  await expect(tileCount(page, 'Follow-ups due')).toHaveText('2');
});

test('a failed save puts the old status back', async ({ page }) => {
  const { patches } = await boot(page, OWNER, 500);
  // @ts-ignore
  await page.evaluate(() => navigate('tvstatus'));
  await pick(page, 4, 'cancelled');
  await expect.poll(() => patches.length).toBe(1);
  await expect(boardRow(page, 4)).toHaveAttribute('data-status', 'booking_closed');
});

test('Today shows a teammate only their own inquiries; the board has no Staff column', async ({ page }) => {
  await boot(page, STAFF);
  // @ts-ignore
  await page.evaluate(() => navigate('travelhome'));
  const summary = page.locator('#tvHomeBody .card', { hasText: 'Inquiry status' });
  // Rita owns Asha (new) and Ravi (first call) — Meera's overdue follow-up and John's booking aren't hers.
  await expect(summary.locator('.tv-chip')).toHaveText(['🆕 New inquiry1', '📞 First call done1']);
  await expect(summary).not.toContainText('follow-up due');
  await expect(page.locator('#tvHomeBody')).not.toContainText('Meera');
  await summary.locator('.tv-chip', { hasText: 'First call done' }).click();
  await expect(page.locator('#pageTvstatus')).toBeVisible();
  await expect(page.locator('#tsBody .tsb-cols')).not.toContainText('Staff');
  // The full list comes back once Home is done — the board still has its own rules.
  // @ts-ignore
  expect(await page.evaluate(() => allLeads.length)).toBe(4);
});

test('Today: leads by category, with a period picker; the owner sees every lead', async ({ page }) => {
  await boot(page, OWNER);
  // @ts-ignore
  await page.evaluate(() => navigate('travelhome'));
  const report = page.locator('#tvCategoryReport');
  await expect(report.locator('tbody tr')).toHaveCount(3);
  await expect(report.locator('tbody tr', { hasText: 'Visa' }).locator('td')).toHaveText(['🛂 Visa', '1', '1', '0', '0', '0%']);
  await expect(report.locator('tfoot td')).toHaveText(['Total', '4', '4', '0', '0', '0%']);
  await report.locator('tbody tr', { hasText: 'Visa' }).click();
  await expect(page.locator('#leadCategoryFilter')).toHaveValue('Visa');
  await expect(page.locator('#leadsCategoryChips .lv-tab.active')).toContainText('Visa');
});

test('travel status and the pipeline stage move together', async ({ page }) => {
  const { patches } = await boot(page);
  const status = () => patches.filter((p) => p.TravelStatus);
  // @ts-ignore
  await page.evaluate(() => navigate('tvstatus'));
  // Booking closed → the lead is Won (and the usual won-lead bookkeeping runs: ClosedAt).
  await pick(page, 1, 'booking_closed');
  await expect.poll(() => status().length).toBe(1);
  expect(status()[0]).toMatchObject({ Id: 1, TravelStatus: 'booking_closed', Stage: 'won' });
  await expect.poll(() => patches.some((p) => p.Id === 1 && p.ClosedAt)).toBe(true);
  // Back to an open status → reopened.
  await pick(page, 1, 'negotiating');
  await expect.poll(() => status().length).toBe(2);
  expect(status()[1]).toMatchObject({ Id: 1, TravelStatus: 'negotiating', Stage: 'new' });
  // Cancelled → Lost; an open status on an open lead leaves Stage alone.
  await pick(page, 2, 'cancelled');
  await expect.poll(() => status().length).toBe(3);
  expect(status()[2]).toMatchObject({ Id: 2, Stage: 'lost' });
  await pick(page, 3, 'quote_sent');
  await expect.poll(() => status().length).toBe(4);
  expect(status()[3].Stage).toBeUndefined();
  // Marked Won elsewhere → shows Booking closed (auto).
  // @ts-ignore
  await page.evaluate(() => { allLeads.find((l) => l.Id === 3).Stage = 'won'; renderTravelStatus(); });
  await expect(boardRow(page, 3)).toHaveAttribute('data-status', 'booking_closed');
  await expect(boardRow(page, 3)).toContainText('auto');
});

/* ── Service Category picker + Reports → 🗂️ Service Category ── */
test('the Leads table category picker saves the category on the lead', async ({ page }) => {
  const { patches, fieldsAdded } = await boot(page);
  // @ts-ignore
  await page.evaluate(() => { navigate('leads'); _leadsActiveView = 'all'; if (!_leadsTableView) toggleLeadsView(); });
  await expect(page.locator('#leadsTable thead')).toContainText('Category');
  const sel = page.locator('#leadsTable tr', { hasText: 'Ravi' }).locator('select.ts-cat');
  await expect(sel).toHaveValue('');
  await sel.selectOption('Air Ticket');
  await expect.poll(() => patches.length).toBe(1);
  expect(patches[0]).toEqual({ Id: 2, ServiceCategory: 'Air Ticket' });
  expect(fieldsAdded).toEqual(['ServiceCategory']);
  // @ts-ignore
  expect(await page.evaluate(() => allLeads.find(l => l.Id === 2).ServiceCategory)).toBe('Air Ticket');
  // Clearing is saved too.
  await page.locator('#leadsTable tr', { hasText: 'Asha' }).locator('select.ts-cat').selectOption('');
  await expect.poll(() => patches.length).toBe(2);
  expect(patches[1]).toEqual({ Id: 1, ServiceCategory: '' });
});

test('a failed category save puts the old category back', async ({ page }) => {
  const { patches } = await boot(page, OWNER, 500);
  // @ts-ignore
  await page.evaluate(() => navigate('tvstatus'));
  await page.locator('#tsBody .tsb-row[data-lead="1"] select.ts-cat').selectOption('Hotel');
  await expect.poll(() => patches.length).toBe(1);
  await expect(page.locator('#tsBody .tsb-row[data-lead="1"] select.ts-cat')).toHaveValue('Visa');
  // @ts-ignore
  expect(await page.evaluate(() => allLeads.find(l => l.Id === 1).ServiceCategory)).toBe('Visa');
});

test('Edit Lead saves a cleared category and keeps one that is not in the list', async ({ page }) => {
  const { patches } = await boot(page);
  await page.evaluate(() => {
    // @ts-ignore
    allLeads.push({ Id: 5, Name: 'Old', Phone: '915', Owner: '', Date: new Date().toISOString(), Stage: 'new', ServiceCategory: 'Cruise' });
    // @ts-ignore
    window.loadAll = async () => {};
    // @ts-ignore
    openEditLead(allLeads.find(l => l.Id === 5));
  });
  await expect(page.locator('#fServiceCategory')).toHaveValue('Cruise');
  // @ts-ignore
  await page.evaluate(() => { openEditLead(allLeads.find(l => l.Id === 1)); $id('fServiceCategory').value = ''; return saveLead(); });
  await expect.poll(() => patches.find(p => p.Id === 1)).toBeTruthy();
  expect(patches.find(p => p.Id === 1).ServiceCategory).toBe('');
});

test('Reports → Service Category counts leads per category and the filter narrows reports', async ({ page }) => {
  await boot(page);
  await page.evaluate(() => {
    // @ts-ignore
    _rptOlder = { at: Date.now(), list: [], complete: true, loading: null };
    // @ts-ignore
    allLeads[0].Stage = 'won'; allLeads[0].DealValue = 500;
    // @ts-ignore
    navigate('reports'); renderReportsSubPage('category');
  });
  await expect(page.locator('#rptTabCategory')).toBeVisible();
  await expect(page.locator('#rptCategory')).toBeVisible();
  const row = c => page.locator('#rptCatTbl tbody tr', { hasText: c });
  await expect(row('Visa')).toContainText('100%');
  await expect(row('Umrah and Hajj')).toBeVisible();
  await expect(row('Uncategorised').locator('td').nth(1)).toHaveText('2');
  await expect(page.locator('#rptCatTbl tfoot')).toContainText('4');
  await expect(page.locator('#rptCatOwnerTbl')).toContainText('Rita');
  await page.locator('#rptCategory').selectOption('Visa');
  await expect(page.locator('#rptCatTbl tbody tr')).toHaveCount(1);
  // @ts-ignore
  expect(await page.evaluate(() => rptLeads().map(l => l.Id))).toEqual([1]);
});

/* ── Custom service categories (Settings → 🗂️ Service Categories) ── */
test('custom categories from Settings show in every picker, and can be added and removed', async ({ page }) => {
  const { patches, fieldsAdded } = await boot(page);
  // patchClient re-reads the client record to confirm the save — echo back what was patched.
  let saved = JSON.stringify(['Cruise']);
  await page.route(/\/nocodb\/api\/v2\/tables\/[^/]+\/records\/7$/, (route) => route.fulfill({ json: { Id: 7, industry: 'travel', lead_categories_custom: saved } }));
  page.on('request', (req) => { if (req.method() === 'PATCH' && /lead_categories_custom/.test(req.postData() || '')) saved = JSON.parse(req.postData()).lead_categories_custom; });
  await page.evaluate(() => {
    // @ts-ignore
    clientRecord.lead_categories_custom = JSON.stringify(['Cruise', 'Hotel']); // a duplicate of a built-in is ignored
    // @ts-ignore
    applyTheme('travel');
  });
  const values = sel => page.locator(sel + ' option').evaluateAll(os => os.map(o => o.value).filter(Boolean));
  expect((await values('#fServiceCategory')).slice(-3)).toEqual(['Marketing Messages', 'Other Services', 'Cruise']);
  expect(await values('#leadCategoryFilter')).toContain('Cruise');
  // @ts-ignore
  await page.evaluate(() => navigate('tvstatus'));
  expect(await values('#tsBody .tsb-row[data-lead="1"] select.ts-cat')).toContain('Cruise');
  expect(await values('#tsBody .tsb-row[data-lead="1"] select.ts-cat')).toContain('Marketing Messages');

  // Settings: add one, then remove one.
  await page.evaluate(() => { /* @ts-ignore */ navigate('settings'); /* @ts-ignore */ populateSettings(); });
  await expect(page.locator('#leadCatSettings')).toBeVisible();
  await expect(page.locator('#leadCatBuiltIn')).toContainText('Marketing Messages');
  await expect(page.locator('#leadCatCustom')).toContainText('Cruise');
  await page.locator('#leadCatNew').fill('Visa');
  await page.locator('#leadCatAddBtn').click();
  await expect(page.locator('#leadCatMsg')).toContainText('already in the list');
  await page.locator('#leadCatNew').fill('Holiday Homes');
  await page.locator('#leadCatAddBtn').click();
  await expect(page.locator('#leadCatMsg')).toContainText('Added Holiday Homes');
  expect(patches.at(-1)).toEqual({ Id: 7, lead_categories_custom: JSON.stringify(['Cruise', 'Holiday Homes']) });
  expect(fieldsAdded).toContain('lead_categories_custom');
  expect(await values('#fServiceCategory')).toContain('Holiday Homes');
  page.once('dialog', d => d.accept());
  await page.locator('#leadCatCustom button[aria-label="Remove Cruise"]').click();
  await expect(page.locator('#leadCatMsg')).toContainText('Removed Cruise');
  expect(patches.at(-1)).toEqual({ Id: 7, lead_categories_custom: JSON.stringify(['Holiday Homes']) });
  expect(await values('#fServiceCategory')).not.toContain('Cruise');
});

test('Service Categories settings are hidden for non-travel accounts', async ({ page }) => {
  await boot(page);
  await page.evaluate(() => { /* @ts-ignore */ clientRecord.industry = 'healthcare'; /* @ts-ignore */ navigate('settings'); /* @ts-ignore */ populateSettings(); });
  await expect(page.locator('#leadCatSettings')).toBeHidden();
});

test('a teammate\'s category change shows on an open dashboard without a reload, and survives a refresh', async ({ page }) => {
  await boot(page);
  await page.route(/\/nocodb\/api\/v2\/tables\/[^/]+\/records\/2\?fields=Id,ServiceCategory$/, (route) => route.fulfill({ json: { Id: 2, ServiceCategory: 'Umrah and Hajj' } }));
  // @ts-ignore
  await page.evaluate(() => { navigate('leads'); _leadsActiveView = 'all'; if (!_leadsTableView) toggleLeadsView(); });
  const sel = page.locator('#leadsTable select.ts-cat[data-lead="2"]');
  await expect(sel).toHaveValue('');
  // What the Worker broadcasts after a teammate's confirmed save.
  // @ts-ignore
  await page.evaluate(() => onLiveLeadUpdatedEvent({ type: 'lead_updated', lead_ids: [2], fields: ['ServiceCategory'], by: 'rep@example.com' }));
  await expect(sel).toHaveValue('Umrah and Hajj');
  // @ts-ignore
  expect(await page.evaluate(() => allLeads.find(l => l.Id === 2).ServiceCategory)).toBe('Umrah and Hajj');
  // The session cache a refresh paints first carries it too.
  // @ts-ignore
  const cached = await page.evaluate(() => JSON.parse(sessionStorage.getItem(_CACHE_KEY())).list.find(l => l.Id === 2).ServiceCategory);
  expect(cached).toBe('Umrah and Hajj');
});

test('a changed status does not flip back when the 60s refresh repaints from the cache', async ({ page }) => {
  const { patches } = await boot(page);
  // @ts-ignore
  await page.evaluate(() => navigate('tvstatus'));
  // A cache written before the change (what the 60s poll used to repaint from for up to 5 minutes).
  await page.evaluate(() => {
    // @ts-ignore
    sessionStorage.setItem(_CACHE_KEY(), JSON.stringify({ ts: Date.now(), list: allLeads.map(l => ({ ...l })) }));
  });
  await pick(page, 1, 'quote_sent');
  await expect.poll(() => patches.length).toBe(1);
  // @ts-ignore
  await page.evaluate(() => loadAll());
  await expect(tileCount(page, 'Quote sent')).toHaveText('1');
  await expect(boardRow(page, 1)).toHaveAttribute('data-status', 'quote_sent');
  // The cache itself now carries the new status, so a reload shows it too.
  await expect.poll(() => page.evaluate(() => {
    // @ts-ignore
    return JSON.parse(sessionStorage.getItem(_CACHE_KEY())).list.find(l => l.Id === 1).TravelStatus;
  })).toBe('quote_sent');
});

test('a leads reload that started before the save does not undo it', async ({ page }) => {
  await boot(page);
  // @ts-ignore
  await page.evaluate(() => navigate('tvstatus'));
  await pick(page, 1, 'negotiating');
  // The server copy read before the save landed: still no status.
  const out = await page.evaluate(() => {
    // @ts-ignore
    const stale = allLeads.map(l => ({ ...l, TravelStatus: l.Id === 1 ? '' : l.TravelStatus }));
    // @ts-ignore
    return _applyLeadEdits(stale, Date.now() - 60000).find(l => l.Id === 1).TravelStatus;
  });
  expect(out).toBe('negotiating');
});

test("a teammate's status change shows on an open Status Board without a reload", async ({ page }) => {
  await boot(page);
  await page.route(WORKER + '/nocodb/api/v2/tables/*/records/1?*', (route) =>
    route.fulfill({ json: { Id: 1, TravelStatus: 'payment_pending', TravelStatusBy: STAFF } }));
  // @ts-ignore
  await page.evaluate(() => navigate('tvstatus'));
  await expect(tileCount(page, 'Payment pending')).toHaveText('0');
  // @ts-ignore
  await page.evaluate((STAFF) => onLiveLeadUpdatedEvent({ type: 'lead_updated', lead_ids: [1], fields: ['TravelStatus', 'TravelStatusBy'], by: STAFF }), STAFF);
  await expect(tileCount(page, 'Payment pending')).toHaveText('1');
  await expect(boardRow(page, 1)).toHaveAttribute('data-status', 'payment_pending');
});

test('group cards filter the board, and the chip row narrows to that group', async ({ page }) => {
  await boot(page);
  // @ts-ignore
  await page.evaluate(() => navigate('tvstatus'));
  await page.locator('#tsBody .tsb-group[data-group="__won"]').click();
  await expect(page.locator('#tsBody .tsb-row')).toHaveCount(1);
  await expect(page.locator('#tsBody .tsb-chip')).toHaveCount(3); // Booking closed, Ticket issued, Travelled
  await page.locator('#tsBody .tsb-group[data-group="__open"]').click();
  await expect(page.locator('#tsBody .tsb-row')).toHaveCount(3);
  await page.locator('#tsBody .tsb-chip[data-status="first_call"]').click();
  await expect(page.locator('#tsBody .tsb-row')).toHaveCount(1);
  // The group stays highlighted while one of its statuses is picked; Clear filters resets everything.
  await expect(page.locator('#tsBody .tsb-group[data-group="__open"]')).toHaveClass(/\bon\b/);
  await page.locator('#tsBody .tsb-clear').first().click();
  await expect(page.locator('#tsBody .tsb-row')).toHaveCount(4);
});

test('picking Follow up pending saves the status and the chosen date in one change', async ({ page }) => {
  const { patches } = await boot(page);
  // @ts-ignore
  await page.evaluate(() => navigate('tvstatus'));
  await boardRow(page, 1).locator('.tsb-pill').click();
  await page.locator('#tsbSheet .tsb-opt[data-status="follow_up_pending"]').click();
  await page.locator('#tsbSheet .tsb-dates button[data-days="3"]').click();
  await expect.poll(() => patches.length).toBe(1);
  expect(patches[0]).toMatchObject({ Id: 1, TravelStatus: 'follow_up_pending', TravelFollowUpAt: iso(3) });
  await expect(boardRow(page, 1)).toHaveAttribute('data-status', 'follow_up_pending');
});

test('Esc closes the picker without saving, and focus goes back to the pill', async ({ page }) => {
  const { patches } = await boot(page);
  // @ts-ignore
  await page.evaluate(() => navigate('tvstatus'));
  await boardRow(page, 2).locator('.tsb-pill').click();
  await expect(page.locator('#tsbSheet .tsb-opt.cur')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Escape');
  await expect(page.locator('#tsbSheet')).toHaveCount(0);
  await expect(boardRow(page, 2).locator('.tsb-pill')).toBeFocused();
  expect(patches.length).toBe(0);
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  test('rows are cards with a full-width status button, and the picker is a bottom sheet', async ({ page }) => {
    const { patches } = await boot(page);
    // @ts-ignore
    await page.evaluate(() => navigate('tvstatus'));
    // No sideways scrolling of the page.
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    const pill = boardRow(page, 1).locator('.tsb-pill');
    const pb = await pill.boundingBox(), rb = await boardRow(page, 1).boundingBox();
    expect(pb.width).toBeGreaterThan(rb.width * 0.8);
    expect(pb.height).toBeGreaterThanOrEqual(44);
    await pill.tap();
    const sb = await page.locator('#tsbSheet').boundingBox();
    expect(Math.round(sb.y + sb.height)).toBeGreaterThanOrEqual(843);
    expect(sb.width).toBeGreaterThan(380);
    await page.locator('#tsbSheet .tsb-opt[data-status="quote_sent"]').tap();
    await expect.poll(() => patches.length).toBe(1);
    expect(patches[0]).toMatchObject({ Id: 1, TravelStatus: 'quote_sent' });
  });
});

test('bulk: tick inquiries, set one status for all of them, or assign them', async ({ page }) => {
  const { patches } = await boot(page);
  // @ts-ignore
  await page.evaluate(() => navigate('tvstatus'));
  await boardRow(page, 1).locator('.tsb-ck').check();
  await boardRow(page, 2).locator('.tsb-ck').check();
  await expect(page.locator('.tsb-bulk')).toContainText('2 selected');
  await page.locator('.tsb-bulk .tsb-bbtn').click();
  await page.locator('#tsbSheet .tsb-opt[data-status="quote_sent"]').click();
  await expect.poll(() => patches.filter(p => p.TravelStatus === 'quote_sent').map(p => p.Id).sort()).toEqual([1, 2]);
  await expect(page.locator('.tsb-bulk')).toHaveCount(0);
  await expect(tileCount(page, 'Quote sent')).toHaveText('2');
  // Assign: one PATCH with every picked inquiry.
  await boardRow(page, 1).locator('.tsb-ck').check();
  await boardRow(page, 3).locator('.tsb-ck').check();
  await page.locator('.tsb-bulk .tsb-bsel').selectOption(STAFF);
  await expect.poll(() => patches.find(p => Array.isArray(p))).toEqual([{ Id: 1, Owner: STAFF }, { Id: 3, Owner: STAFF }]);
});

test('a lost status asks why, and Reports counts the reasons', async ({ page }) => {
  const { patches } = await boot(page);
  // @ts-ignore
  await page.evaluate(() => navigate('tvstatus'));
  await boardRow(page, 1).locator('.tsb-pill').click();
  await page.locator('#tsbSheet .tsb-opt[data-status="booking_not_done"]').click();
  await page.locator('#tsbSheet [data-reason="Price too high"]').click();
  await expect.poll(() => patches.length).toBeGreaterThanOrEqual(1);
  expect(patches[0]).toMatchObject({ Id: 1, TravelStatus: 'booking_not_done', TravelLostReason: 'Price too high' });
  expect(JSON.parse(patches[0].TravelStatusLog)[0]).toMatchObject({ to: 'booking_not_done', reason: 'Price too high' });
  await expect(boardRow(page, 1)).toContainText('Price too high');
  // @ts-ignore
  await page.evaluate(() => { navigate('reports'); _reportsPage = 'tvstatus'; renderReportsTravelStatus(); });
  await expect(page.locator('#reportsContent')).toContainText('Why bookings were lost');
  await expect(page.locator('#reportsContent .ts-lr')).toHaveCount(1);
  await expect(page.locator('#reportsContent .ts-lr')).toContainText('Price too high');
  await expect(page.locator('#reportsContent .ts-lr b')).toHaveText('1');
});

// HTML5 drag and drop, fired directly (a target column off-screen would otherwise scroll the board
// between mouse down and drop).
async function kbDrag(page, from, to) {
  await page.evaluate(({ from, to }) => {
    const dt = new DataTransfer(), src = document.querySelector(from), dst = document.querySelector(to);
    src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt }));
    dst.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
    dst.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
    src.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }));
  }, { from, to });
}

test('Board view: a column per status; drag a card or use its move button', async ({ page }) => {
  const { patches } = await boot(page);
  // @ts-ignore
  await page.evaluate(() => navigate('tvstatus'));
  await page.locator('.tsb-seg button[data-view="board"]').click();
  await expect(page.locator('.tsk-col')).toHaveCount(15);
  await expect(page.locator('.tsk-col[data-col="new"] .tsk-card')).toHaveCount(1);
  await kbDrag(page, '.tsk-card[data-lead="1"]', '.tsk-col[data-col="negotiating"]');
  await expect.poll(() => patches.length).toBe(1);
  expect(patches[0]).toMatchObject({ Id: 1, TravelStatus: 'negotiating' });
  await expect(page.locator('.tsk-col[data-col="negotiating"] .tsk-card[data-lead="1"]')).toHaveCount(1);
  // Dropping on Follow up pending asks for the date first.
  await page.locator('.tsk-card[data-lead="2"] .tsk-move').click();
  await page.locator('#tsbSheet .tsb-opt[data-status="follow_up_pending"]').click();
  await page.locator('#tsbSheet .tsb-dates button[data-days="7"]').click();
  await expect.poll(() => patches.length).toBe(2);
  expect(patches[1]).toMatchObject({ Id: 2, TravelStatus: 'follow_up_pending', TravelFollowUpAt: iso(7) });
});

test('Leads → Pipeline for a travel account uses the Status Board stages', async ({ page }) => {
  const { patches } = await boot(page);
  // @ts-ignore
  await page.evaluate(() => { navigate('leads'); setLeadsViewMode('pipeline'); });
  await expect(page.locator('#kanbanWrap .tsk-col')).toHaveCount(15);
  await expect(page.locator('#kanbanWrap .tsk-col[data-col="booking_closed"] .tsk-card')).toContainText('John');
  await kbDrag(page, '#kanbanWrap .tsk-card[data-lead="1"]', '#kanbanWrap .tsk-col[data-col="quote_sent"]');
  await expect.poll(() => patches.length).toBe(1);
  expect(patches[0]).toMatchObject({ Id: 1, TravelStatus: 'quote_sent' });
  await expect(page.locator('#kanbanWrap .tsk-col[data-col="quote_sent"] .tsk-card[data-lead="1"]')).toHaveCount(1);
});

test('saved default view, My follow-ups, the due badge and the auto follow-up switch', async ({ page }) => {
  const { patches } = await boot(page);
  // @ts-ignore
  await page.evaluate(() => navigate('tvstatus'));
  // Due badge on the Status Board tab: Meera's overdue follow-up.
  await expect(page.locator('#travelNav [data-page="tvstatus"] .tsb-badge')).toHaveText('1');
  await page.locator('.tsb-preset', { hasText: 'My follow-ups' }).click();
  await expect(page.locator('#tsBody .tsb-row')).toHaveCount(1);
  await expect(page.locator('#tsBody .tsb-row')).toContainText('Meera');
  await page.locator('.tsb-seg button[data-view="board"]').click();
  await page.locator('.tsb-preset', { hasText: 'Save as default' }).click();
  await expect(page.locator('.tsb-preset', { hasText: 'My default' })).toBeVisible();
  // A fresh page load opens with the saved view.
  // @ts-ignore
  await page.evaluate(() => { _tsPrefsLoaded = false; _tsView = 'list'; _tsFilter = { status: '', owner: '', cat: '', q: '' }; renderTravelStatus(); });
  await expect(page.locator('.tsb-seg button[data-view="board"]')).toHaveClass(/\bon\b/);
  await expect(page.locator('.tsk-card')).toHaveCount(1);
  // Owner-only switch, saved on the client record.
  await page.locator('.tsb-preset[data-auto]').click();
  await expect.poll(() => patches.find(p => 'travel_auto_followup' in p)).toEqual({ Id: 7, travel_auto_followup: 'No' });
  await expect(page.locator('.tsb-preset[data-auto]')).toContainText('Off');
});

test.describe('swipe on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  test('swipe right moves to the next step with Undo; swipe left opens the follow-up dates', async ({ page }) => {
    const { patches } = await boot(page);
    // @ts-ignore
    await page.evaluate(() => navigate('tvstatus'));
    const swipe = async (id, dx) => page.evaluate(({ id, dx }) => {
      const row = document.querySelector(`#tsBody .tsb-row[data-lead="${id}"] .tsb-av`);
      const r = row.getBoundingClientRect(), x = r.left + 5, y = r.top + 5;
      const t = (cx) => new Touch({ identifier: 1, target: row, clientX: cx, clientY: y });
      row.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, touches: [t(x)] }));
      for (let i = 1; i <= 5; i++) row.dispatchEvent(new TouchEvent('touchmove', { bubbles: true, touches: [t(x + dx * i / 5)] }));
      row.dispatchEvent(new TouchEvent('touchend', { bubbles: true, touches: [] }));
    }, { id, dx });
    await swipe(1, 130); // Asha: New inquiry → First call done
    await expect.poll(() => patches.length).toBe(1);
    expect(patches[0]).toMatchObject({ Id: 1, TravelStatus: 'first_call' });
    await page.locator('#_undoToast button').click();
    await expect.poll(() => patches.length).toBe(2);
    expect(patches[1]).toMatchObject({ Id: 1, TravelStatus: 'new' });
    await swipe(2, -130);
    await expect(page.locator('#tsbSheet .tsb-dates')).toBeVisible();
  });
});

test('lead card notes are saved through the server and a teammate\'s note shows live', async ({ page }) => {
  await boot(page);
  const posted = [];
  await page.route(WORKER + '/chats/v2/note', async (route) => {
    const b = route.request().postDataJSON(); posted.push(b);
    const n = { text: b.text, author: OWNER, ts: new Date().toISOString() };
    return route.fulfill({ json: { ok: true, note: n, notes: [{ text: 'Old note', author: STAFF, ts: '2026-01-01T00:00:00.000Z' }, n] } });
  });
  // @ts-ignore
  await page.evaluate(() => { claimLeadIfUnowned = async () => {}; openDetail(1); });
  await page.locator('#noteInput').fill('Wants a sea-view room');
  // @ts-ignore
  await page.evaluate(() => addNote());
  await expect.poll(() => posted).toEqual([{ lead_id: 1, text: 'Wants a sea-view room' }]);
  // The stored list (with the teammate's older note) comes back, newest first.
  await expect(page.locator('#detailNotes .note-item')).toContainText(['Wants a sea-view room', 'Old note']);
  // @ts-ignore
  await page.evaluate((STAFF) => onLiveNoteEvent({ type: 'note', lead_id: 1, note: { text: 'Paid the advance', author: STAFF, ts: new Date(Date.now() + 5000).toISOString() } }), STAFF);
  await expect(page.locator('#detailNotes .note-item').first()).toContainText('Paid the advance');
  await expect(page.locator('#detailNotes .note-item').first()).toContainText('Rita');
});

// 🗂 Pipeline: each enquiry shows its Service Category as a coloured label (one colour per category,
// the same on the Status Board and the Leads list), changeable on the card, with a category filter.
test('pipeline cards show the service category as a coloured label that can be changed on the card', async ({ page }) => {
  const { patches } = await boot(page);
  // @ts-ignore
  await page.evaluate(() => { _leadsActiveView = 'all'; navigate('leads'); setLeadsViewMode('pipeline'); });
  const card = id => page.locator(`#kanbanWrap .tsk-card[data-lead="${id}"]`);
  const pill = id => card(id).locator('select.ts-catpill');
  const colour = loc => loc.evaluate(el => getComputedStyle(el).color);
  await expect(pill(1)).toHaveValue('Visa');
  await expect(pill(1)).toHaveClass(/set/);
  await expect(pill(4)).toHaveValue('Umrah and Hajj');
  expect(await colour(pill(1))).not.toBe(await colour(pill(4)));   // different categories, different colours
  await expect(pill(2)).toHaveValue('');
  await expect(pill(2)).not.toHaveClass(/set/);

  // Set it from the card: saved on the lead, and the label takes the category's colour.
  await pill(2).selectOption('Visa');
  await expect.poll(() => patches.length).toBe(1);
  expect(patches[0]).toEqual({ Id: 2, ServiceCategory: 'Visa' });
  await expect(pill(2)).toHaveClass(/set/);
  expect(await colour(pill(2))).toBe(await colour(pill(1)));       // same category, same colour

  // Filter the pipeline to one category.
  await page.locator('#kanbanWrap select.tsk-sel[aria-label="Service category"]').selectOption('Visa');
  await expect(page.locator('#kanbanWrap .tsk-card')).toHaveCount(2);
  await page.locator('#kanbanWrap select.tsk-sel[aria-label="Service category"]').selectOption('__none');
  await expect(page.locator('#kanbanWrap .tsk-card')).toHaveCount(1);
  await expect(card(3)).toBeVisible();

  // The Leads list's category picker uses the same colour.
  // @ts-ignore
  await page.evaluate(() => tsSetKbCat(''));
  const visaColour = await colour(pill(1));
  // @ts-ignore
  await page.evaluate(() => setLeadsViewMode('list'));
  const listSel = page.locator('#leadsList select.ts-cat[data-lead="1"]');
  await expect(listSel).toHaveValue('Visa');
  expect(await colour(listSel)).toBe(visaColour);
});

test('the stage editor links to the campaign builder: Follow-ups opens on 🧩 Campaigns', async ({ page }) => {
  await boot(page);
  // @ts-ignore
  await page.evaluate(() => tsOpenStageEditor());
  const link = page.locator('#modalTsStages').getByRole('link', { name: 'Open the campaign builder →' });
  await expect(page.locator('#modalTsStages')).toContainText('drip campaigns');
  await link.click();
  await expect(page.locator('#pageBroadcast')).toBeVisible();
  await expect(page.locator('#campaignsFrame')).toHaveAttribute('src', 'broadcast.html?embed=1&view=followups#campaigns');
});
