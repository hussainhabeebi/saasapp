// 🎯 Closing Mode in the browser (closing-mode-ui.js): the settings + pipeline pane, the lead-row
// chip, and the lead panel block with its actions. Hermetic: a blank page with the script, every
// Worker call answered by the route stub below.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const W = 'https://worker.test';
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type, Authorization' };

async function setup(page, handler) {
  const calls = [];
  await page.route(W + '/**', async (route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
    const body = req.postData() ? JSON.parse(req.postData()) : null;
    calls.push({ url: req.url(), method: req.method(), body });
    const r = await handler(req.url(), body, req.method());
    return route.fulfill({ status: r.status || 200, headers: { ...CORS, 'Content-Type': 'application/json' }, body: JSON.stringify(r.json) });
  });
  await page.setContent('<!doctype html><html><body><div id="pane"></div><div id="lead" style="display:none"></div></body></html>');
  await page.addScriptTag({ path: path.resolve(__dirname, '../closing-mode-ui.js') });
  return calls;
}

const SETTINGS = {
  enabled: true, razorpay_connected: false, last_run_at: new Date().toISOString(), last_result: { sent: 3, closed: 1 },
  config: { soft_mode: true, intent_trigger: true, quote_validity_days: 7, ladder_hours: [3, 24, 72], soft_ladder_hours: [6, 48], max_messages: 6,
    quiet_start: 21, quiet_end: 9, template_name: '', ai_followups: true, max_discount_pct: 5, max_concessions: 2,
    concessions: [{ kind: 'terms', label: 'Split payment' }, { kind: 'addon', label: 'Free airport pickup' }],
    payment_links: false, deposit_pct: 0, unpaid_link_minutes: 45, hot_alert_amount: 0, hot_alert_always: false },
};
const PIPELINE = {
  enabled: true,
  summary: { counts: { quoted: 2, negotiate: 1, pay: 1 }, open: 4, open_value: 250000, won: 3, lost: 1, close_rate: 75, median_hours_to_pay: 30,
    top_blockers: [{ blocker: 'price', count: 2 }] },
  leads: [{ lead_id: 7, name: 'Asha <b>K</b>', mode: 'full', stage: 'negotiate', quoted_item: 'Umrah Premium', quoted_amount: 120000, currency: '₹',
    blocker: 'price', pay_link: true, pay_opened: true, followups_sent: 2, next_due_at: new Date(Date.now() + 5 * 3600000).toISOString() }],
};

test('pane shows the pipeline (escaped) and saves settings', async ({ page }) => {
  const calls = await setup(page, (url, body, method) => {
    if (url.endsWith('/closing/settings')) return { json: method === 'POST' ? { ok: true } : SETTINGS };
    if (url.endsWith('/closing/pipeline')) return { json: PIPELINE };
    return { status: 404, json: {} };
  });
  await page.evaluate((w) => ClosingModeUI.renderPane(document.getElementById('pane'), w, 'tok'), W);
  const pane = page.locator('#pane');
  await expect(pane).toContainText('Closing pipeline');
  await expect(pane).toContainText('75%');
  await expect(pane).toContainText('Umrah Premium');
  await expect(pane).toContainText('Opened, not paid');
  await expect(pane).toContainText('Top blockers: Price (2)');
  await expect(pane).toContainText('Connect Razorpay first');
  // The lead name is text, not markup.
  await expect(pane.locator('a[href="dashboard.html?lead=7"]')).toHaveText('Asha <b>K</b>');

  await pane.locator('summary').click();
  await pane.locator('[data-cm="max_discount_pct"]').fill('3');
  await pane.locator('[data-cm="ladder_hours"]').fill('4, 30, 80');
  await pane.locator('[data-cm="concessions"]').fill('Split payment\n5% off if paid today');
  await pane.locator('#cmSave').click();
  await expect(pane.locator('#cmSaveMsg')).toHaveText('Saved ✓');
  const save = calls.find((c) => c.method === 'POST');
  expect(save.body.config.max_discount_pct).toBe(3);
  expect(save.body.config.ladder_hours).toEqual([4, 30, 80]);
  expect(save.body.config.concessions).toEqual([{ kind: 'addon', label: 'Split payment' }, { kind: 'discount', label: '5% off if paid today' }]);
  expect(save.body.config.soft_mode).toBe(true);
});

test('chip only for open closing stages', async ({ page }) => {
  await setup(page, () => ({ json: {} }));
  const r = await page.evaluate(() => [
    ClosingModeUI.chipHtml({ ClosingMode: 'full', ClosingStage: 'negotiate' }),
    ClosingModeUI.chipHtml({ ClosingMode: '', ClosingStage: 'won' }),
    ClosingModeUI.chipHtml({}),
  ]);
  expect(r[0]).toContain('Negotiate');
  expect(r[1]).toBe('');
  expect(r[2]).toBe('');
});

test('lead block: hidden when off, shows the deal and runs actions', async ({ page }) => {
  let state = { stage: 'pay', mode: 'full', quoted_item: 'Umrah Premium', quoted_amount: 120000, currency: '₹', blocker: 'price', quote_expires_at: '2026-12-20T00:00:00Z',
    pay_link_url: 'https://rzp.io/i/x', pay_link_opened_at: '2026-12-12T01:00:00Z' };
  let enabled = false;
  const calls = await setup(page, (url, body) => {
    if (url.endsWith('/closing/lead/7')) return { json: { enabled, state, floor: 114000, next: { status: 'waiting', due_at: new Date(Date.now() + 3600000).toISOString(), purpose: 'payment_help' } } };
    if (url.endsWith('/closing/lead/7/action')) {
      if (body.action === 'won') state = { ...state, stage: 'won', closed_reason: 'manual_won' };
      return { json: { ok: true, state } };
    }
    return { status: 404, json: {} };
  });
  await page.evaluate((w) => ClosingModeUI.renderLead(document.getElementById('lead'), w, 'tok', 7), W);
  await expect(page.locator('#lead')).toBeHidden();

  enabled = true;
  await page.evaluate((w) => ClosingModeUI.renderLead(document.getElementById('lead'), w, 'tok', 7), W);
  const lead = page.locator('#lead');
  await expect(lead).toBeVisible();
  await expect(lead).toContainText('Umrah Premium');
  await expect(lead).toContainText('valid until 2026-12-20');
  await expect(lead).toContainText('opened, not paid');
  await expect(lead).toContainText('Lowest price the bot may give');
  await lead.locator('[data-cm-act="won"]').click();
  await expect(lead).toContainText('Last closing: Won');
  expect(calls.some((c) => c.body?.action === 'won')).toBe(true);
});
