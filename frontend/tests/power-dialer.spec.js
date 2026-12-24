// Power Dial v3 (dashboard.html #powerDialer): one card with three states — idle (Call) → live
// (End & log) → outcome (text list) — plus the "Continue on WhatsApp" bottom sheet. Same hermetic
// file:// setup as lead-actions.spec.js: no backend, ncPatch/fetch stubbed in the page.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dashboardUrl = 'file://' + path.resolve(__dirname, '../dashboard.html');

async function openDialer(page, { waConnected = false, convHistory = '' } = {}) {
  await page.route('**/*', (route) => {
    const url = route.request().url();
    if (url.startsWith('file://')) return route.continue();
    return route.abort();
  });
  await page.goto(dashboardUrl, { waitUntil: 'domcontentloaded' });
  await page.evaluate(({ waConnected, convHistory }) => {
    document.getElementById('app').classList.add('show');
    document.getElementById('gate')?.style.setProperty('display', 'none');
    // @ts-ignore
    window.__patches = [];
    // @ts-ignore
    window.__sent = [];
    // @ts-ignore
    window.ncPatch = async (_url, body) => { window.__patches.push(body); };
    // @ts-ignore
    window.freshConvHistory = async (l) => JSON.parse(l.ConvHistory || '[]');
    // @ts-ignore
    window.autoWaFollowUp = () => {};
    // @ts-ignore
    window.renderLeadsCurrentView = () => {};
    // @ts-ignore
    window.__nav = [];
    // @ts-ignore
    window.navigate = (p) => window.__nav.push(p);
    // @ts-ignore
    window.chatSelectLead = (id) => window.__nav.push('lead:' + id);
    const realFetch = window.fetch;
    // @ts-ignore
    window.fetch = async (url, opts) => {
      if (String(url).endsWith('/wa/send')) { window.__sent.push(JSON.parse(opts.body)); return new Response('{"ok":true}', { status: 200 }); }
      return realFetch(url, opts);
    };
    // @ts-ignore
    clientRecord = waConnected ? { wa_phone_id: '1', wa_token_connected: true } : {};
    // @ts-ignore
    allLeads = [
      { Id: 1, Name: 'Rahul Menon', Phone: '919847012345', Stage: 'contacted', ConvHistory: convHistory },
      { Id: 2, Name: 'Asha K', Phone: '919800000002', Stage: 'new',
        CallLog: JSON.stringify([{ outcome: 'Moved to WhatsApp', at: new Date().toISOString() }]) },
    ];
    // @ts-ignore
    window.buildPowerDialerQueue([1, 2]);
  }, { waConnected, convHistory });
  return page.locator('#powerDialer');
}

test('idle shows one primary Call action, no outcome list', async ({ page }) => {
  const pd = await openDialer(page);
  await expect(pd).toHaveAttribute('data-state', 'idle');
  await expect(pd.locator('#pdName')).toHaveText('Rahul Menon');
  await expect(pd.locator('#pdProgress')).toHaveText('1 of 2');
  await expect(pd.locator('.pd-primary:visible')).toHaveCount(1);
  await expect(pd.getByRole('button', { name: /Continue on WhatsApp/ })).toBeHidden();
});

test('Call → End & log → outcome list; picking one logs and advances', async ({ page }) => {
  const pd = await openDialer(page);
  // Same as the real pdStartCall minus the tel: hand-off, which would leave the page.
  await page.evaluate(() => { window.pdStartCall = (e) => { e?.preventDefault(); _pdCallStart = Date.now(); _pdSaveState(); pdSetState('live'); }; });
  await pd.locator('#pdCallBtn').click();
  await expect(pd).toHaveAttribute('data-state', 'live');
  await pd.getByRole('button', { name: 'End & log call' }).click();
  await expect(pd).toHaveAttribute('data-state', 'outcome');
  await pd.getByRole('button', { name: /Answered/ }).click();
  await expect(pd.locator('#pdName')).toHaveText('Asha K');
  await expect(pd).toHaveAttribute('data-state', 'idle');
  const log = await page.evaluate(() => JSON.parse(allLeads[0].CallLog));
  expect(log[0].outcome).toBe('Answered');
});

test('keyboard: 1–4 log outcomes, W opens the WhatsApp sheet', async ({ page }) => {
  const pd = await openDialer(page);
  await page.evaluate(() => pdSetState('outcome'));
  await page.keyboard.press('w');
  await expect(pd).toHaveClass(/pd-sheet-open/);
  await page.keyboard.press('Escape');
  await expect(pd).not.toHaveClass(/pd-sheet-open/);
  await page.keyboard.press('2');
  await expect(pd.locator('#pdName')).toHaveText('Asha K');
  expect(await page.evaluate(() => JSON.parse(allLeads[0].CallLog)[0].outcome)).toBe('No Answer');
});

test('lead whose last call moved to WhatsApp is labelled "Prefers WhatsApp"', async ({ page }) => {
  const pd = await openDialer(page);
  await expect(pd.locator('#pdPref')).toBeHidden();
  await page.evaluate(() => pdNext());
  await expect(pd.locator('#pdPref')).toBeVisible();
});

test('WhatsApp inside the 24h window: Send goes from the business number and logs "Moved to WhatsApp"', async ({ page }) => {
  const recent = JSON.stringify([{ role: 'user', content: 'hi', ts: new Date().toISOString() }]);
  const pd = await openDialer(page, { waConnected: true, convHistory: recent });
  await page.evaluate(() => pdSetState('outcome'));
  await pd.getByRole('button', { name: /Continue on WhatsApp/ }).click();
  await expect(pd.locator('#pdSheetTitle')).toHaveText('Message Rahul');
  await expect(pd.locator('#pdWaText')).toHaveValue(/^Hi Rahul, thanks for your time/);
  await pd.locator('#pdWaPrimary').click();
  await expect(pd.locator('#pdName')).toHaveText('Asha K');
  const sent = await page.evaluate(() => window.__sent);
  expect(sent).toHaveLength(1);
  expect(sent[0].phone).toBe('919847012345');
  expect(await page.evaluate(() => JSON.parse(allLeads[0].CallLog)[0].outcome)).toBe('Moved to WhatsApp');
});

test('WhatsApp outside the 24h window: offers a template via Chats, keeps the queue minimized', async ({ page }) => {
  const pd = await openDialer(page, { waConnected: true });
  await page.evaluate(() => pdSetState('outcome'));
  await pd.getByRole('button', { name: /Continue on WhatsApp/ }).click();
  await expect(pd.locator('#pdWaPrimary')).toHaveText('Choose a template');
  await expect(pd.locator('#pdWaNote')).toContainText('24 hours');
  await pd.locator('#pdWaPrimary').click();
  await expect(pd).toBeHidden();
  await expect(page.locator('#pdResume')).toBeVisible();
  await expect(page.locator('#pdResume')).toContainText('2 of 2');
  expect(await page.evaluate(() => window.__nav)).toEqual(['chats', 'lead:1']);
  expect(await page.evaluate(() => window.__sent)).toHaveLength(0);
  await page.locator('#pdResume').click();
  await expect(pd.locator('#pdName')).toHaveText('Asha K');
});

test('no Business API: opens WhatsApp with the message pre-filled', async ({ page }) => {
  const pd = await openDialer(page);
  await page.evaluate(() => { window.__opened = []; window.open = (u) => { window.__opened.push(u); }; pdSetState('outcome'); });
  await pd.getByRole('button', { name: /Continue on WhatsApp/ }).click();
  await expect(pd.locator('#pdWaPrimary')).toHaveText('Open WhatsApp');
  await expect(pd.locator('#pdWaSecondary')).toBeHidden();
  await pd.locator('#pdWaPrimary').click();
  const opened = await page.evaluate(() => window.__opened);
  expect(opened[0]).toMatch(/^https:\/\/wa\.me\/919847012345\?text=Hi%20Rahul/);
});

test('phone width: no horizontal scroll, sheet fits', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 740 });
  const pd = await openDialer(page);
  await page.evaluate(() => { pdSetState('outcome'); pdOpenWaSheet(); });
  const box = await pd.locator('#pdSheet').boundingBox();
  expect(box.width).toBeLessThanOrEqual(375);
  expect(await page.evaluate(() => document.getElementById('powerDialer').scrollWidth)).toBeLessThanOrEqual(375);
});

test('pre-call brief: what they asked, answers, last call, opener — hidden once logging', async ({ page }) => {
  const pd = await openDialer(page, { convHistory: JSON.stringify([
    { role: 'user', content: 'Do you have 2BHK flats in Kakkanad?' },
    { role: 'assistant', content: 'Yes! What is your budget?' },
    { role: 'user', content: 'Around 60 lakh' },
  ]) });
  await page.evaluate(() => {
    allLeads[0].QualAnswers = JSON.stringify({ Name: 'Rahul', Budget: '60L', Timeline: '3 months' });
    allLeads[0].CallLog = JSON.stringify([{ outcome: 'Callback Requested', at: new Date().toISOString(), notes: 'Call after 5pm' }]);
    allLeads[0].LastObjectionCategory = 'price';
    pdRenderCurrent();
  });
  const brief = pd.locator('#pdBrief');
  await expect(brief).toBeVisible();
  await expect(brief).toContainText('“Around 60 lakh”');
  await expect(brief).toContainText('Budget: 60L · Timeline: 3 months');
  await expect(brief).not.toContainText('Name: Rahul');
  await expect(brief).toContainText('Callback Requested');
  await expect(brief).toContainText('Call after 5pm');
  await expect(brief).toContainText('price');
  await expect(brief.locator('.pd-open')).toContainText('Hi Rahul, calling back as promised');
  await page.evaluate(() => pdSetState('outcome'));
  await expect(brief).toBeHidden();
});

test('pre-call brief: a brand-new lead still gets a first-call line and an opener', async ({ page }) => {
  const pd = await openDialer(page);
  const brief = pd.locator('#pdBrief');
  await expect(brief.locator('li')).toHaveCount(2);
  await expect(brief).toContainText('First call');
  await expect(brief.locator('.pd-open')).toContainText('Hi Rahul, thanks for reaching out');
});

test('a leads refresh while logging leaves the dialer alone — notes box stays, minimized stays minimized', async ({ page }) => {
  const pd = await openDialer(page);
  await page.evaluate(() => pdSetState('outcome')); // "Log outcome" without a call
  await pd.locator('#pdNoteInput').fill('Wants a site visit Sunday');
  await page.evaluate(() => { allLeads = allLeads.map((l) => ({ ...l })); pdTryRestore(); }); // the 60s poll
  await expect(pd).toHaveAttribute('data-state', 'outcome');
  await expect(pd.locator('#pdNoteInput')).toHaveValue('Wants a site visit Sunday');
  expect(await page.evaluate(() => _pdQueue[0] === allLeads[0])).toBe(true); // fresh lead objects swapped in
  await page.evaluate(() => { pdMinimize(); pdTryRestore(); });
  await expect(pd).toBeHidden();
  await expect(page.locator('#pdResume')).toBeVisible();
});

test('notes typed during a call survive an Android tab-kill', async ({ page }) => {
  const pd = await openDialer(page);
  await page.evaluate(() => { _pdCallStart = Date.now(); _pdSaveState(); pdSetState('live'); });
  await pd.locator('#pdNoteInput').fill('Budget 60L, needs loan');
  // Simulate the page being reloaded from scratch with the same sessionStorage
  await page.evaluate(() => { _pdQueue = []; document.getElementById('pdNoteInput').value = ''; pdTryRestore(); });
  await expect(pd).toHaveAttribute('data-state', 'outcome');
  await expect(pd.locator('#pdNoteInput')).toHaveValue('Budget 60L, needs loan');
});

test('on a short phone screen the top of the outcome card stays reachable', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 360 });
  const pd = await openDialer(page);
  await page.evaluate(() => pdSetState('outcome'));
  await pd.evaluate((el) => { el.scrollTop = 0; });
  const name = await pd.locator('#pdName').boundingBox();
  expect(name.y).toBeGreaterThanOrEqual(0);
});

test('closing Log Call by hand forgets the pending call so it does not pop back', async ({ page }) => {
  await openDialer(page);
  await page.evaluate(() => { exitPowerDialer(); window.startCallTimer(1); });
  const modal = page.locator('#modalCall');
  await expect(modal).toHaveClass(/open/);
  await page.locator('#modalCall .modal-footer').getByRole('button', { name: 'Cancel' }).click();
  await expect(modal).not.toHaveClass(/open/);
  await expect(page.locator('#overlay')).not.toHaveClass(/show/);
  expect(await page.evaluate(() => Object.keys(_callInProgress).length)).toBe(0);
  expect(await page.evaluate(() => sessionStorage.getItem('lv_call_progress'))).toBe('{}');
  // Tapping outside does the same
  await page.evaluate(() => window.startCallTimer(1));
  await page.evaluate(() => closeAllModals());
  await expect(modal).not.toHaveClass(/open/);
  expect(await page.evaluate(() => Object.keys(_callInProgress).length)).toBe(0);
});

// Three agents on one account: each Power Dial queue and Pipeline holds only that agent's leads.
async function asStaff(page, me = 'anu@x.com') {
  await page.route('**/*', (route) => (route.request().url().startsWith('file://') ? route.continue() : route.abort()));
  await page.goto(dashboardUrl, { waitUntil: 'domcontentloaded' });
  await page.evaluate((me) => {
    document.getElementById('app').classList.add('show');
    document.getElementById('gate')?.style.setProperty('display', 'none');
    // @ts-ignore
    window.__patches = []; window.ncPatch = async (_u, body) => { window.__patches.push(body); };
    // @ts-ignore
    window.__notes = [];
    const realFetch = window.fetch;
    // @ts-ignore
    window.fetch = async (url, opts) => {
      if (String(url).endsWith('/chats/v2/note')) { const b = JSON.parse(opts.body); window.__notes.push(b); return new Response(JSON.stringify({ ok: true, notes: [{ text: b.text }] }), { status: 200 }); }
      if (String(url).includes('fields=Owner')) return new Response('{"Owner":""}', { status: 200 });
      return realFetch(url, opts);
    };
    // @ts-ignore
    window.autoWaFollowUp = () => {}; window.renderLeadsCurrentView = () => {}; window.freshConvHistory = async () => [];
    // @ts-ignore
    myEmail = me;
    // @ts-ignore
    clientRecord = { authentik_email: 'boss@x.com', team_emails: 'anu@x.com,ben@x.com,cy@x.com', lead_routing: JSON.stringify({ enabled: true }) };
    const cb = JSON.stringify([{ outcome: 'No Answer', at: new Date().toISOString() }]);
    // @ts-ignore
    allLeads = [
      { Id: 1, Name: 'Mine', Phone: '919800000001', Stage: 'new', Owner: 'anu@x.com', CallLog: cb },
      { Id: 2, Name: 'Bens', Phone: '919800000002', Stage: 'new', Owner: 'ben@x.com', CallLog: cb },
      { Id: 3, Name: 'Cys', Phone: '919800000003', Stage: 'contacted', Owner: 'CY@x.com', CallLog: cb },
    ];
  }, me);
}

test('staff Power Dial queue holds only their own leads, even when given other ids', async ({ page }) => {
  await asStaff(page);
  const queue = await page.evaluate(() => { buildPowerDialerQueue(); const a = _pdQueue.map((l) => l.Id); buildPowerDialerQueue([1, 2, 3]); return [a, _pdQueue.map((l) => l.Id)]; });
  expect(queue).toEqual([[1], [1]]);
});

test('staff Pipeline board shows only their own leads', async ({ page }) => {
  await asStaff(page);
  const names = await page.evaluate(() => { clientRecord.industry = 'general'; renderKanban(); return [...document.querySelectorAll('#kanbanWrap .kb-name')].map((e) => e.textContent.trim()); });
  expect(names).toEqual(['Mine']);
});

test('the account owner still sees every lead in the Pipeline', async ({ page }) => {
  await asStaff(page, 'boss@x.com');
  const names = await page.evaluate(() => { clientRecord.industry = 'general'; _leadsOwnerScope = 'all'; allLeads.forEach((l) => { l.Stage = 'new'; }); renderKanban(); return [...document.querySelectorAll('#kanbanWrap .kb-name')].map((e) => e.textContent.trim()); });
  expect(names).toEqual(['Mine', 'Bens', 'Cys']);
});

test('call notes: stage prompt is only a placeholder; typed notes are saved to the call and the Notes list', async ({ page }) => {
  await asStaff(page);
  const pd = page.locator('#powerDialer');
  await page.evaluate(() => buildPowerDialerQueue());
  await expect(pd.locator('#pdNoteInput')).toHaveValue('');
  await page.evaluate(() => pdSetState('outcome'));
  await pd.locator('#pdNoteInput').fill('Wants pricing on Monday');
  await pd.getByRole('button', { name: /Answered/ }).click();
  await expect.poll(() => page.evaluate(() => window.__notes.length)).toBe(1);
  const r = await page.evaluate(() => ({ call: JSON.parse(allLeads[0].CallLog)[0], note: window.__notes[0] }));
  expect(r.call.notes).toBe('Wants pricing on Monday');
  expect(r.note).toEqual({ lead_id: 1, text: '📞 Answered — Wants pricing on Monday' });
});

test('an untouched notes box saves no notes', async ({ page }) => {
  await asStaff(page);
  await page.evaluate(() => { buildPowerDialerQueue(); pdSetState('outcome'); });
  await page.locator('#powerDialer').getByRole('button', { name: /No answer/ }).click();
  await expect.poll(() => page.evaluate(() => JSON.parse(allLeads[0].CallLog).length)).toBe(2);
  const r = await page.evaluate(() => ({ notes: JSON.parse(allLeads[0].CallLog)[0].notes, sent: window.__notes.length }));
  expect(r).toEqual({ notes: '', sent: 0 });
});

test('KMC: Interested and Not interested are in the dialer, the Log Call form and the row buttons; other accounts are unchanged', async ({ page }) => {
  const pd = await openDialer(page);
  await page.evaluate(() => pdSetState('outcome'));
  await expect(pd.locator('.pd-row:visible')).toHaveCount(5);
  await page.evaluate(() => { clientRecord = { custom_dashboard: 'kmc' }; pdSetState('outcome'); });
  await expect(pd.getByRole('button', { name: 'Interested 5' })).toBeVisible();
  await pd.getByRole('button', { name: 'Not interested 6' }).click();
  await expect.poll(() => page.evaluate(() => window.__patches.some(p => /"outcome":"Not Interested"/.test(p.CallLog || '')))).toBe(true);
  const options = () => page.evaluate(() => { openCallLog(1); return [...document.querySelectorAll('#callOutcome option')].filter(o => !o.disabled).map(o => o.value); });
  expect(await options()).toEqual(['Answered', 'No Answer', 'Voicemail', 'Callback Requested', 'Interested', 'Not Interested']);
  await page.evaluate(() => { clientRecord = {}; });
  expect(await options()).toEqual(['Answered', 'No Answer', 'Voicemail', 'Callback Requested']);
});
