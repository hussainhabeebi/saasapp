// Edit Lead (dashboard.html saveLeadNow / ncPatch), after "Could not save the lead:
// ERR_DATABASE_OP_FAILED" (2026-12-09): an edit keeps the lead's arrival Date and its Language, an
// edit the Worker kept while NocoDB's database refused it says "Saved … will sync", and NocoDB's raw
// error codes become a sentence a rep understands. Hermetic file:// setup like lead-origin.spec.js.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dashboardUrl = 'file://' + path.resolve(__dirname, '../dashboard.html');
const OLD = '2026-11-02T08:00:00.000Z';

async function open(page, answer) {
  const patches = [];
  await page.route('**/*', async (route) => {
    const req = route.request(), url = req.url();
    if (url.startsWith('file://')) return route.continue();
    if (url.includes('/meta/tables/')) return route.fulfill({ json: { columns: [] } });
    if (url.includes('/records') && req.method() === 'PATCH') { patches.push(JSON.parse(req.postData())); return route.fulfill(answer()); }
    return route.abort();
  });
  await page.goto(dashboardUrl, { waitUntil: 'domcontentloaded' });
  await page.evaluate((OLD) => {
    document.getElementById('app').classList.add('show');
    // @ts-ignore
    clientId = 7; clientRecord = { authentik_email: 'boss@x.com', language: 'en' }; myEmail = 'boss@x.com'; window.loadAll = async () => {};
    // @ts-ignore
    allLeads = [{ Id: 10000618, Name: 'Sreelakshmi', Phone: '919876500067', Stage: 'new', Score: 'Cold', Date: OLD, Language: 'ml' }];
    window.openEditLead(allLeads[0]);
  }, OLD);
  return patches;
}

test('an edit keeps the arrival date and the customer\'s language', async ({ page }) => {
  const patches = await open(page, () => ({ json: [{ Id: 10000618 }] }));
  await page.locator('#fNotes').fill('Called, wants a quote');
  await page.evaluate(() => window.saveLead());
  await expect.poll(() => patches.length).toBe(1);
  const body = [].concat(patches[0])[0];
  expect(body.Notes).toBe('Called, wants a quote');
  expect(body).not.toHaveProperty('Date');
  expect(body).not.toHaveProperty('Language');
});

test('an edit kept while the database refused it says it is saved and will sync', async ({ page }) => {
  await open(page, () => ({ json: [{ Id: 10000618 }], headers: { 'x-leads-store': 'queued', 'Access-Control-Expose-Headers': 'x-leads-store' } }));
  await page.evaluate(() => window.saveLead());
  await expect(page.locator('#_toast')).toContainText('will sync automatically');
});

test('NocoDB\'s raw ERR_DATABASE_OP_FAILED becomes a plain sentence', async ({ page }) => {
  await open(page, () => ({ status: 400, json: { error: 'ERR_DATABASE_OP_FAILED', message: 'Database operation failed' } }));
  await page.evaluate(() => window.saveLead());
  const toast = page.locator('#_toast');
  await expect(toast).toContainText('the database did not accept the change right now');
  await expect(toast).not.toContainText('ERR_DATABASE_OP_FAILED');
});
