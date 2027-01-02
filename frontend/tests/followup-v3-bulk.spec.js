// Leads → Follow-up V3 controls (followup-v3-bulk.js): the Follow-up column and filters, quick
// selection, the bulk bar's Follow-up menu with its dry-run confirm dialog, Undo, the row pill's
// own actions, and long-press selection in the phone app (m.html).
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dashboardUrl = 'file://' + path.resolve(__dirname, '../dashboard.html');
const mUrl = 'file://' + path.resolve(__dirname, '../m.html');
const soon = new Date(Date.now() + 3 * 3600e3).toISOString();
const LEADS = [
  { Id: 1, Name: 'Asha', Phone: '919800000001' },
  { Id: 2, Name: 'Binu', Phone: '919800000002' },
  { Id: 3, Name: 'Chitra', Phone: '919800000003' },
  { Id: 4, Name: 'Devi', Phone: '919800000004' },
];
const STATES = [
  { lead_id: 1, status: 'scheduled', reason: 'scheduled', next_step: 2, next_due_at: soon, label: 'Nudge 2 · after 6h' },
  { lead_id: 2, status: 'paused', reason: 'manual_pause', manual: 'paused', manual_until: new Date(Date.now() + 3 * 86400e3).toISOString() },
  { lead_id: 3, status: 'not_enrolled', reason: 'existing_lead', failed: true },
];

// Answers the Worker's /followups/v3/* calls; records POST bodies.
async function v3Routes(page, { bulk } = {}) {
  const posts = [];
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.protocol === 'file:') return route.continue();
    if (url.pathname.endsWith('/followups/v3/leads')) return route.fulfill({ json: { enabled: true, list: STATES, stop_reasons: ['won', 'lost', 'not_interested', 'wrong_number', 'other'], max: 500 } });
    if (url.pathname.endsWith('/followups/v3/bulk')) {
      const body = JSON.parse(route.request().postData() || '{}');
      posts.push(body);
      return route.fulfill({ json: bulk(body) });
    }
    if (url.pathname.endsWith('/session/me')) return route.fulfill({ json: { email: 'owner@x.test', client: { authentik_email: 'owner@x.test', client_name: 'Couplo' }, session_token: 'fresh' } });
    if (url.pathname.endsWith('/chats/v2/counts')) return route.fulfill({ json: { unread: 0, needs: 0, mine: 0, unassigned: 0 } });
    if (url.pathname.endsWith('/chats/v2/list')) return route.fulfill({ json: { rows: [] } });
    if (/\/nocodb\/api\/v2\/tables\/[^/]+\/records$/.test(url.pathname)) return route.fulfill({ json: { list: LEADS.map((l) => ({ ClientId: '48', Stage: 'new', Date: new Date().toISOString(), ...l })) } });
    return route.abort();
  });
  return posts;
}
const enrollAnswer = (b) => ({
  ok: true, action: b.action, dry_run: !!b.dry_run,
  done: [{ lead_id: 3, name: 'Chitra', before: { lead_id: 3, manual: null }, status: 'scheduled', next: { step: 3, label: 'Template · day 1', due_at: soon } }],
  skipped: [{ lead_id: 1, name: 'Asha', code: 'already', text: 'Already in a sequence' }],
  skip_reasons: [{ code: 'already', text: 'Already in a sequence', n: 1 }],
  undo: b.dry_run ? null : [{ lead_id: 3, manual: null }],
});

async function openLeads(page, table = true) {
  await page.goto(dashboardUrl, { waitUntil: 'domcontentloaded' });
  await page.evaluate(async ([leads, table]) => {
    document.getElementById('app').classList.add('show');
    document.getElementById('gate')?.style.setProperty('display', 'none');
    document.querySelectorAll('.page').forEach((p) => p.classList.add('hidden'));
    document.getElementById('pageLeads').classList.remove('hidden');
    // @ts-ignore
    sessionToken = 't';
    const now = new Date().toISOString();
    // @ts-ignore
    allLeads = leads.map((l) => ({ Stage: 'new', Score: 'Cold', ...l, Date: now }));
    // @ts-ignore
    _leadsActiveView = 'all';
    // @ts-ignore
    await fbLoadLeadsStates();
    // @ts-ignore
    if (table) toggleLeadsView(); else renderLeadsCurrentView();
  }, [LEADS, table]);
}

test('table: Follow-up column, V3 filters, quick select', async ({ page }) => {
  await v3Routes(page);
  await openLeads(page);
  const tbl = page.locator('#leadsTable');
  await expect(tbl.locator('thead')).toContainText('Follow-up');
  await expect(tbl.locator('tr', { hasText: 'Asha' }).locator('.fb-pill')).toContainText('Step 2/5');
  await expect(tbl.locator('tr', { hasText: 'Binu' }).locator('.fb-pill')).toContainText('Paused · until');
  await expect(tbl.locator('tr', { hasText: 'Chitra' }).locator('.fb-pill')).toHaveAttribute('aria-label', /last send failed/);
  await expect(tbl.locator('tr', { hasText: 'Devi' }).locator('.fb-pill')).toContainText('Not checked yet');

  await page.selectOption('#leadFollowupFilter', 'v3_paused');
  await expect(tbl.locator('tbody tr')).toHaveCount(1);
  await page.selectOption('#leadFollowupFilter', 'v3_none');
  await expect(tbl.locator('tbody tr')).toHaveCount(2); // Chitra (not enrolled) + Devi (never checked)
  await page.selectOption('#leadFollowupFilter', '');

  await page.locator('#leadsSelectShortcuts').getByRole('button', { name: /All shown/ }).click();
  await expect(page.locator('#leadsBulkBar')).toContainText('4 selected');
  await expect(page.locator('#leadsBulkBar .fb-menu')).toBeVisible();
  await page.locator('#leadsSelectShortcuts').getByRole('button', { name: 'Clear selection' }).click();
  await expect(page.locator('#leadsBulkBar')).toBeHidden();
  await tbl.locator('thead input[type=checkbox]').check();
  await expect(page.locator('#leadsBulkBar')).toContainText('4 selected');
});

test('bulk Start: dry run shows counts and skip reasons, apply sends only the eligible leads, Undo restores', async ({ page }) => {
  const posts = await v3Routes(page, { bulk: (b) => (b.action === 'restore' ? { ok: true, done: [{ lead_id: 3 }], skipped: [] } : enrollAnswer(b)) });
  await openLeads(page);
  await page.evaluate(() => { /* @ts-ignore */ addToBulkSelection(allLeads.filter((l) => l.Id === 1 || l.Id === 3)); });
  await page.locator('#leadsBulkBar .fb-menu').selectOption('enroll');
  const dlg = page.getByRole('dialog', { name: 'Start follow-ups' });
  await expect(dlg).toContainText('1 lead will be started');
  await expect(dlg).toContainText('1 skipped');
  await expect(dlg).toContainText('Already in a sequence — 1');
  await expect(dlg).toContainText('First up: Chitra — Template · day 1');
  expect(posts[0]).toMatchObject({ action: 'enroll', lead_ids: [1, 3], dry_run: true });
  await dlg.getByRole('button', { name: 'Start 1 lead' }).click();
  await expect(dlg).toBeHidden();
  expect(posts[1]).toEqual({ action: 'enroll', lead_ids: [3] });
  const toast = page.locator('.fb-toast');
  await expect(toast).toContainText('1 lead started');
  await toast.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => posts[2]?.action).toBe('restore');
  expect(posts[2].restore).toEqual([{ lead_id: 3, manual: null }]);
  await expect(page.locator('.fb-toast')).toContainText('Undone');
});

test('Stop needs a reason before the button is enabled; Escape closes the dialog', async ({ page }) => {
  const posts = await v3Routes(page, { bulk: (b) => ({ ...enrollAnswer(b), done: [{ lead_id: 1, name: 'Asha', before: { lead_id: 1 }, status: 'stopped' }], skipped: [], skip_reasons: [] }) });
  await openLeads(page);
  await page.locator('#leadsTable tr', { hasText: 'Asha' }).locator('.fb-pill').click();
  const menu = page.getByRole('menu');
  await expect(menu).toContainText('Asha');
  await menu.getByRole('menuitem', { name: 'Stop for good…' }).click();
  const dlg = page.getByRole('dialog', { name: 'Stop follow-ups for good' });
  const go = dlg.getByRole('button', { name: 'Stop 1 lead' });
  await expect(go).toBeDisabled();
  await dlg.getByLabel('Why stop?').selectOption('wrong_number');
  await expect(go).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(dlg).toBeHidden();
  expect(posts.filter((p) => !p.dry_run)).toEqual([]);
});

test('Pause sends the chosen date', async ({ page }) => {
  const posts = await v3Routes(page, { bulk: (b) => ({ ...enrollAnswer(b), done: [{ lead_id: 1, name: 'Asha', before: { lead_id: 1 }, status: 'paused' }], skipped: [], skip_reasons: [] }) });
  await openLeads(page, false);
  await page.locator('#leadsList .lead-item', { hasText: 'Asha' }).locator('.fb-pill').click();
  await page.getByRole('menuitem', { name: 'Pause…' }).click();
  const dlg = page.getByRole('dialog', { name: 'Pause follow-ups' });
  await dlg.getByRole('button', { name: '7 days' }).click();
  await dlg.getByRole('button', { name: 'Pause 1 lead' }).click();
  await expect(dlg).toBeHidden();
  const apply = posts.find((p) => !p.dry_run);
  const days = (Date.parse(apply.until) - Date.now()) / 86400e3;
  expect(days).toBeGreaterThan(6.9); expect(days).toBeLessThan(7.1);
});

test('phone app: long-press selects, the bottom bar opens the same dialog', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const posts = await v3Routes(page, { bulk: enrollAnswer });
  await page.goto(mUrl);
  await page.evaluate(() => { localStorage.clear(); localStorage.setItem('lv_cid', '48'); localStorage.setItem('lv_session', 't'); });
  await page.goto(mUrl);
  // @ts-ignore
  await page.evaluate(() => go('leads'));
  const row = page.locator('#leadList .lead', { hasText: 'Chitra' });
  const box = await row.locator('.info').boundingBox();
  await page.mouse.move(box.x + 20, box.y + 20);
  await page.mouse.down();
  await page.waitForTimeout(650);
  await page.mouse.up();
  await expect(row).toHaveClass(/sel/);
  const bar = page.locator('#mSelBar');
  await expect(bar).toContainText('1 selected');
  // A tap adds another lead instead of opening it.
  await page.locator('#leadList .lead', { hasText: 'Asha' }).locator('.info').click();
  await expect(bar).toContainText('2 selected');
  await bar.getByRole('button', { name: 'Start' }).click();
  await expect(page.getByRole('dialog', { name: 'Start follow-ups' })).toContainText('1 lead will be started');
  expect(posts[0].lead_ids.sort()).toEqual([1, 3]);
});
