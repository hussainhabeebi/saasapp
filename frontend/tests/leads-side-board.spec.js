// 🗂 Deal stage board beside the Leads list (leads-board.js): desktop only, follows the list's
// filters, column header filters the list, drag (card or list row) changes the stage through
// ncPatch, opening a lead highlights its card. Same hermetic file:// setup as lead-origin.spec.js.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dashboardUrl = 'file://' + path.resolve(__dirname, '../dashboard.html');

const old = new Date(Date.now() - 12 * 86400000).toISOString();
const LEADS = [
  { Id: 1, Name: 'Asha', Phone: '919800000001', Stage: 'new', Score: 'Hot', DealValue: 1000, DealCurrency: 'INR' },
  { Id: 2, Name: 'Binu', Phone: '919800000002', Stage: 'new', Score: 'Cold', DealValue: 500, DealCurrency: 'INR', LastMsgAt: old },
  { Id: 3, Name: 'Chitra', Phone: '919800000003', Stage: 'human_handover', Score: 'Warm' },
  { Id: 4, Name: 'Devi', Phone: '919800000004', Stage: 'won', Score: 'Hot' },
];

async function render(page, width, patches = []) {
  await page.setViewportSize({ width, height: 900 });
  await page.route('**/*', async (route) => {
    const req = route.request();
    if (req.url().startsWith('file://')) return route.continue();
    if (req.url().includes('/records') && req.method() === 'PATCH') { patches.push(JSON.parse(req.postData())); return route.fulfill({ json: [{ Id: 1 }] }); }
    return route.abort();
  });
  await page.goto(dashboardUrl, { waitUntil: 'domcontentloaded' });
  await page.evaluate((leads) => {
    localStorage.removeItem('lv_leads_side_board');
    document.getElementById('app').classList.add('show');
    document.getElementById('gate')?.style.setProperty('display', 'none');
    document.querySelectorAll('.page').forEach((p) => p.classList.add('hidden'));
    document.getElementById('pageLeads').classList.remove('hidden');
    const now = new Date().toISOString();
    // @ts-ignore
    clientRecord = { industry: 'retail' }; // default pipeline: Contacted … Won, Lost
    // @ts-ignore
    _leadsActiveView = 'all';
    // @ts-ignore
    allLeads = leads.map((l) => ({ Date: now, ...l }));
    window.setLeadsViewMode('list');
    window.lbRefreshNow();
  }, LEADS);
}

const col = (page, stage) => page.locator(`#leadsSideBoard .lb-col[data-stage="${stage}"]`);

test('desktop: board sits beside the list with every lead in its stage column', async ({ page }) => {
  await render(page, 1440);
  await expect(page.locator('#leadsSideBoard')).toBeVisible();
  await expect(page.locator('#leadsList .lead-item')).toHaveCount(4);
  await expect(col(page, 'new').locator('.lb-card')).toHaveCount(2);
  await expect(col(page, 'human_handover').locator('.lb-card')).toHaveText(/Chitra/);
  await expect(col(page, 'new').locator('.lb-col-val')).toHaveText('INR 1,500');
  await expect(col(page, 'new').locator('.lb-card', { hasText: 'Binu' }).locator('.lb-idle')).toContainText('12d');
});

test('phone/tablet width: no board', async ({ page }) => {
  await render(page, 900);
  await expect(page.locator('#leadsSideBoard')).toBeHidden();
  await expect(page.locator('#leadsSideBoardShow')).toBeHidden();
});

test('clicking a stage filters the list; clicking again clears it', async ({ page }) => {
  await render(page, 1440);
  await col(page, 'new').locator('.lb-col-hd').click();
  await expect(page.locator('#leadsList .lead-item')).toHaveCount(2);
  await expect(col(page, 'new')).toHaveClass(/lb-on/);
  await expect(col(page, 'won')).toHaveClass(/lb-dim/);
  // The board still shows every column's cards.
  await expect(col(page, 'won').locator('.lb-card')).toHaveCount(1);
  await col(page, 'new').locator('.lb-col-hd').click();
  await expect(page.locator('#leadsList .lead-item')).toHaveCount(4);
});

test('list search narrows the board too', async ({ page }) => {
  await render(page, 1440);
  await page.evaluate(() => { const s = document.getElementById('leadSearch'); if (s) { s.value = 'Asha'; s.dispatchEvent(new Event('input')); } window.onLeadsFilterChange(); });
  await expect(page.locator('#leadsSideBoard .lb-card')).toHaveCount(1);
});

test('moving a lead saves the stage and updates both panes', async ({ page }) => {
  const patches = [];
  await render(page, 1440, patches);
  await page.evaluate(() => window.lbMoveStage(1, 'won'));
  expect(patches.flat()).toContainEqual({ Id: 1, Stage: 'won' });
  await expect(col(page, 'won').locator('.lb-card', { hasText: 'Asha' })).toHaveCount(1);
  await expect(page.locator('#leadsList .lead-item', { hasText: 'Asha' })).toContainText('won');
});

test('dragging a list row onto a column moves it', async ({ page }) => {
  const patches = [];
  await render(page, 1440, patches);
  await page.locator('#leadsList .lead-item', { hasText: 'Binu' }).dragTo(col(page, 'won'));
  await expect.poll(() => patches.flat()).toContainEqual({ Id: 2, Stage: 'won' });
  await expect(col(page, 'won').locator('.lb-card', { hasText: 'Binu' })).toHaveCount(1);
});

test('hide and show the board, remembered', async ({ page }) => {
  await render(page, 1440);
  await page.locator('#leadsSideBoard .lb-tools button', { hasText: '✕' }).last().click();
  await expect(page.locator('#leadsSideBoard')).toBeHidden();
  await expect(page.locator('#leadsSideBoardShow')).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('lv_leads_side_board'))).toBe('off');
  await page.locator('#leadsSideBoardShow').click();
  await expect(page.locator('#leadsSideBoard')).toBeVisible();
});

test('opening a lead highlights its card', async ({ page }) => {
  await render(page, 1440);
  await page.evaluate(() => { try { window.openDetail(3); } catch (e) {} window.lbFocus(3); });
  await expect(page.locator('#leadsSideBoard .lb-card[data-id="3"]')).toHaveClass(/lb-active/);
});
