// Leads → 📤 Import (dashboard.html importHandleFile/doImport): leads are saved 100 per request,
// at most 3 requests at a time; a batch NocoDB refuses is split in halves so only the bad row is
// lost; 401/402/403 stops the import; CSV quoting (line breaks, ";" separator) is read correctly;
// Excel files load SheetJS on demand. Same hermetic file:// setup as lead-origin.spec.js.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dashboardUrl = 'file://' + path.resolve(__dirname, '../dashboard.html');

async function setup(page, onPost) {
  const state = { posts: [], inFlight: 0, maxInFlight: 0, nextId: 1000 };
  await page.route('**/*', async (route) => {
    const req = route.request();
    const url = req.url();
    if (url.startsWith('file://')) return route.continue();
    if (url.includes('/api/v2/meta/tables/')) return route.fulfill({ json: { columns: [{ title: 'CreatedVia' }, { title: 'ExternalRef' }] } });
    if (req.method() === 'POST' && /\/records$/.test(new URL(url).pathname)) {
      const rows = JSON.parse(req.postData());
      state.posts.push(rows);
      state.inFlight++; state.maxInFlight = Math.max(state.maxInFlight, state.inFlight);
      await new Promise((r) => setTimeout(r, 40));
      state.inFlight--;
      const custom = onPost && onPost(rows, state);
      if (custom) return route.fulfill(custom);
      return route.fulfill({ json: rows.map(() => ({ Id: state.nextId++ })) });
    }
    if (/\/records\/\d+\?/.test(url)) return route.fulfill({ json: { CreatedVia: 'import' } });
    return route.fulfill({ json: { list: [] } });
  });
  await page.goto(dashboardUrl, { waitUntil: 'domcontentloaded' });
  await page.evaluate(() => {
    document.getElementById('app').classList.add('show');
    document.getElementById('gate')?.style.setProperty('display', 'none');
    // @ts-ignore
    clientId = 7; clientRecord = { authentik_email: 'boss@x.com', language: 'en' }; myEmail = 'boss@x.com'; allLeads = [];
    window.loadAll = async () => {};
    window.openImport();
  });
  return state;
}

async function upload(page, name, content, mimeType = 'text/csv') {
  await page.locator('#importFile').setInputFiles({ name, mimeType, buffer: Buffer.from(content) });
}

function csvOf(n, extra = '') {
  const lines = ['Name,Phone,Lead ID'];
  for (let i = 0; i < n; i++) lines.push(`Person ${i},+91 90000 ${String(i).padStart(5, '0')},C-${i}`);
  return lines.join('\r\n') + extra;
}

test('250 leads are saved in 3 batches of ≤100, up to 3 at once, and shown at once', async ({ page }) => {
  const state = await setup(page);
  await upload(page, 'leads.csv', csvOf(250));
  await expect(page.locator('#importStatus')).toHaveText('250 rows found');
  await expect(page.locator('#map_Phone')).toHaveValue('1');
  await expect(page.locator('#map_ExternalRef')).toHaveValue('2');
  await page.locator('#importBtn').click();
  await expect(page.locator('#importStatus')).toContainText('✓ Imported 250 leads');
  expect(state.posts.map((p) => p.length)).toEqual([100, 100, 50]);
  expect(state.maxInFlight).toBeGreaterThan(1);
  expect(state.maxInFlight).toBeLessThanOrEqual(3);
  const first = state.posts[0][0];
  expect(first).toMatchObject({ ClientId: '7', Name: 'Person 0', Phone: '919000000000', ExternalRef: 'C-0', Stage: 'new', Score: 'Cold', CreatedVia: 'import' });
  await expect(page.locator('#importResult')).toContainText('Lead Refs:');
  // The new leads are on the page without waiting for a full reload.
  expect(await page.evaluate(() => allLeads.length)).toBe(250);
});

test('a refused batch is split until the bad row is found: only the bad row fails and is listed', async ({ page }) => {
  const state = await setup(page, (rows) => (rows.some((r) => r.Name === 'Person 42') ? { status: 400, json: { msg: 'Invalid value in Name' } } : null));
  await upload(page, 'leads.csv', csvOf(120) + '\r\nNo Phone Here,,X-1');
  await page.locator('#importBtn').click();
  await expect(page.locator('#importStatus')).toContainText('✓ Imported 119 leads');
  await expect(page.locator('#importStatus')).toContainText('2 not imported');
  // The refused batch of 100 is halved until Person 42 is alone — far fewer than 100 requests.
  expect(state.posts.length).toBeLessThan(20);
  expect(state.posts.filter((p) => p.length === 1 && p[0].Name === 'Person 42').length).toBe(1);
  const box = page.locator('#importFailures');
  await expect(box).toContainText('2 rows not imported');
  await expect(box).toContainText('Row 44: Invalid value in Name');
  await expect(box).toContainText('Row 122: No phone number');
  const download = page.waitForEvent('download');
  await box.getByRole('button', { name: /Download rows not imported/ }).click();
  expect((await download).suggestedFilename()).toMatch(/^leads_not_imported_/);
});

test('no permission to add leads stops the import instead of trying every row', async ({ page }) => {
  const state = await setup(page, () => ({ status: 403, json: { error: 'You have read-only access to leads.' } }));
  await upload(page, 'leads.csv', csvOf(450));
  await page.locator('#importBtn').click();
  await expect(page.locator('#importStatus')).toContainText('Import stopped: You have read-only access to leads.');
  expect(state.posts.length).toBeLessThanOrEqual(3);
  expect(state.posts.every((p) => p.length === 100)).toBe(true);
  await expect(page.locator('#importFailures')).toContainText('450 rows not imported');
});

test('CSV: quoted line breaks stay in one row, ";" files and a BOM are read', async ({ page }) => {
  await setup(page);
  await upload(page, 'leads.csv', '﻿Name;Phone;Notes\r\n"Asha; K";9876543210;"line one\nline two"\r\nBinu;9876543211;ok\r\n');
  await expect(page.locator('#importStatus')).toHaveText('2 rows found');
  const parsed = await page.evaluate(() => [_importHeaders, _importRows]);
  expect(parsed).toEqual([['Name', 'Phone', 'Notes'], [['Asha; K', '9876543210', 'line one\nline two'], ['Binu', '9876543211', 'ok']]]);
});

test('Excel: SheetJS is loaded only when needed; numeric phones and dates come through in full', async ({ page }) => {
  let libLoads = 0;
  await setup(page);
  // A stand-in for the SheetJS bundle (the suite runs offline): read() hands back the sheet as the
  // real library would with raw:true + cellDates — numbers as numbers, dates as Date objects.
  await page.route('**/xlsx.full.min.js', (route) => {
    libLoads++;
    return route.fulfill({
      contentType: 'application/javascript',
      body: `window.XLSX={read:()=>({SheetNames:['Empty','Leads'],Sheets:{Empty:{},Leads:{'!ref':'A1:C3'}}}),
        utils:{sheet_to_json:()=>[['Name','Mobile','Enquiry date'],['Asha',919876543210,new Date('2026-12-01T00:00:00Z')],['','',''],['Binu',9876543211,'']]}};`,
    });
  });
  expect(libLoads).toBe(0);
  await upload(page, 'leads.xlsx', 'PK-not-really', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  await expect(page.locator('#importStatus')).toHaveText('2 rows found');
  expect(libLoads).toBe(1);
  const rows = await page.evaluate(() => [_importRows, _importLines]);
  expect(rows).toEqual([[['Asha', '919876543210', '2026-12-01'], ['Binu', '9876543211', '']], [2, 4]]);
  await expect(page.locator('#map_Phone')).toHaveValue('1');
});

test('a file that is neither Excel nor CSV is refused with a clear message', async ({ page }) => {
  await setup(page);
  await upload(page, 'leads.pdf', '%PDF', 'application/pdf');
  await expect(page.locator('#importStatus')).toHaveText('Please choose an Excel (.xlsx, .xls) or CSV file');
});
