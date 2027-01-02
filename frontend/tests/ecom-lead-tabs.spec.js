// Leads → Ecommerce clients: 📋 All Leads → 💬 Replied → 🚫 Not Interested → ✅ Success tabs.
// Each lead's tab is worked out from its Stage / Tags / chat history, so it moves on its own.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dashboardUrl = 'file://' + path.resolve(__dirname, '../dashboard.html');

const agentReply = JSON.stringify([{ role: 'user', content: 'price?' }, { role: 'assistant', by: 'agent', content: 'AED 99' }]);
const botOnly = JSON.stringify([{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'Hello!' }]);
const LEADS = [
  { Id: 1, Name: 'Asha', ConvHistory: botOnly },
  { Id: 2, Name: 'Binu', ConvHistory: agentReply },
  { Id: 3, Name: 'Chitra', Stage: 'contacted' },
  { Id: 4, Name: 'Devi', Tags: 'Not Interested', ConvHistory: agentReply },
  { Id: 5, Name: 'Esha', Stage: 'lost' },
  { Id: 6, Name: 'Farah', Stage: 'won' },
];

async function render(page, industry, view) {
  await page.route('**/*', (route) => (route.request().url().startsWith('file://') ? route.continue() : route.abort()));
  await page.goto(dashboardUrl, { waitUntil: 'domcontentloaded' });
  await page.evaluate(([leads, industry, view]) => {
    document.getElementById('app').classList.add('show');
    document.getElementById('gate')?.style.setProperty('display', 'none');
    document.querySelectorAll('.page').forEach((p) => p.classList.add('hidden'));
    document.getElementById('pageLeads').classList.remove('hidden');
    // @ts-ignore
    clientRecord = { ...(clientRecord || {}), industry };
    const now = new Date().toISOString();
    // @ts-ignore
    allLeads = leads.map((l) => ({ Stage: 'new', Score: 'Cold', ...l, Date: now }));
    // @ts-ignore
    _leadsActiveView = view;
    // @ts-ignore
    renderLeadsCurrentView();
  }, [LEADS, industry, view]);
}
const names = (page) => page.locator('#leadsList .li-name').allInnerTexts().then((t) => t.map((s) => s.trim().split(/\s/)[0]).sort());

test('ecommerce: tabs with counts, All Leads by default', async ({ page }) => {
  await render(page, 'ecommerce', 'needs_action');
  const tabs = page.locator('#leadsViewTabs');
  await expect(tabs).toContainText('📋 All Leads (6)');
  await expect(tabs).toContainText('💬 Replied (2)');
  await expect(tabs).toContainText('🚫 Not Interested (2)');
  await expect(tabs).toContainText('✅ Success (1)');
  await expect(tabs).not.toContainText('Needs Action');
  await expect(tabs.locator('.lv-tab.active')).toContainText('All Leads');
  expect(await names(page)).toEqual(['Asha', 'Binu', 'Chitra', 'Devi', 'Esha', 'Farah']);
});

test('ecommerce: each tab lists its leads, and a lead moves when its status changes', async ({ page }) => {
  await render(page, 'ecommerce', 'all');
  const tab = (t) => page.locator('#leadsViewTabs .lv-tab', { hasText: t }).click();
  await tab('Replied');
  expect(await names(page)).toEqual(['Binu', 'Chitra']);
  await tab('Not Interested');
  expect(await names(page)).toEqual(['Devi', 'Esha']);
  await tab('Success');
  expect(await names(page)).toEqual(['Farah']);
  // Chitra converts → leaves Replied, shows in Success.
  await page.evaluate(() => { /* @ts-ignore */ allLeads.find((l) => l.Name === 'Chitra').Stage = 'won'; /* @ts-ignore */ renderLeadsCurrentView(); });
  expect(await names(page)).toEqual(['Chitra', 'Farah']);
  await expect(page.locator('#leadsViewTabs')).toContainText('💬 Replied (1)');
});

test('other industries keep the usual tabs', async ({ page }) => {
  await render(page, 'real_estate', 'all');
  await expect(page.locator('#leadsViewTabs')).toContainText('Needs Action');
  await expect(page.locator('#leadsViewTabs')).not.toContainText('Success');
});
