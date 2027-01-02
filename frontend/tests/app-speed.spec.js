// App speed (dashboard.html / m.html / chats.js): heavy libraries load on demand from vendor/,
// leads paint from the copy kept on this device (IndexedDB) in a new tab, skeleton rows until the
// first leads arrive, and Chats preloads while the browser is idle. Hermetic file:// setup like
// leads-progressive-load.spec.js.
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dashboardUrl = 'file://' + path.resolve(__dirname, '../dashboard.html');
const TOTAL = 120;
const LEADS = Array.from({ length: TOTAL }, (_, i) => ({ Id: TOTAL - i, ClientId: '7', Name: 'Lead ' + (TOTAL - i), Phone: '9198765' + String(TOTAL - i).padStart(5, '0'), Stage: 'new', Score: 'Cold', Date: new Date(Date.now() - i * 60000).toISOString() }));

async function setup(page, { hangLeads = false } = {}) {
  const vendor = [];
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.protocol === 'file:') { if (url.pathname.includes('/vendor/')) vendor.push(url.pathname.split('/vendor/')[1]); return route.continue(); }
    if (/\/nocodb\/api\/v2\/tables\/[^/]+\/records$/.test(url.pathname)) {
      if (hangLeads) return; // never answers: the server is "slow"
      const offset = Number(url.searchParams.get('offset') || 0), limit = Number(url.searchParams.get('limit') || 25);
      return route.fulfill({ json: { list: LEADS.slice(offset, offset + limit), pageInfo: { isLastPage: offset + limit >= TOTAL } } });
    }
    return route.abort();
  });
  await page.goto(dashboardUrl, { waitUntil: 'domcontentloaded' });
  // @ts-ignore
  await page.evaluate(() => { clientId = '7'; myEmail = 'owner@test.com'; clientRecord = { client_name: 'Test' }; });
  return vendor;
}

test('no CDN scripts block the page; Chart.js loads from vendor/ only when a chart is drawn', async ({ page }) => {
  const html = fs.readFileSync(path.resolve(__dirname, '../dashboard.html'), 'utf8');
  expect(html).not.toMatch(/<script[^>]+src="https:\/\/cdn\./);
  const vendor = await setup(page);
  expect(await page.evaluate(() => typeof window.Chart)).toBe('undefined');
  expect(vendor).toEqual([]);
  // @ts-ignore
  await page.evaluate(() => renderChart());
  await expect.poll(() => page.evaluate(() => typeof window.Chart)).toBe('function');
  expect(vendor.some((v) => v.startsWith('chartjs/chart.umd.min.js'))).toBe(true);
  // jsPDF + autotable on demand, in order; a second call doesn't load them again.
  // @ts-ignore
  await page.evaluate(() => lvLib('jspdf'));
  expect(await page.evaluate(() => typeof window.jspdf?.jsPDF?.API?.autoTable)).toBe('function');
  // @ts-ignore
  await page.evaluate(() => lvLib('jspdf'));
  expect(vendor.filter((v) => v.startsWith('jspdf/jspdf.umd'))).toHaveLength(1);
  // PDF.js gets its worker from this origin too.
  // @ts-ignore
  await page.evaluate(() => lvLib('pdfjs'));
  expect(await page.evaluate(() => window.pdfjsLib.GlobalWorkerOptions.workerSrc)).toMatch(/^vendor\/pdfjs\/pdf\.worker\.min\.js/);
});

test('a new tab shows the leads kept on this device at once, while the server is still slow', async ({ page, context }) => {
  await setup(page);
  // @ts-ignore
  await page.evaluate(() => loadAll());
  // @ts-ignore
  await expect.poll(() => page.evaluate(() => allLeads.length)).toBe(TOTAL);
  // Written to IndexedDB shortly after the load.
  // @ts-ignore
  await expect.poll(() => page.evaluate(async () => (await _leadsIdbRead(2000))?.list?.length || 0), { timeout: 8000 }).toBe(TOTAL);

  const tab = await context.newPage();   // new tab: its sessionStorage is empty
  await setup(tab, { hangLeads: true });
  expect(await tab.evaluate(() => sessionStorage.getItem('lv_leads_7'))).toBeNull();
  // @ts-ignore
  tab.evaluate(() => loadAll()).catch(() => {});
  // @ts-ignore
  await expect.poll(() => tab.evaluate(() => allLeads.length)).toBe(TOTAL);
  await expect(tab.locator('#hUpdated')).toContainText('Cached');

  // Another teammate on the same browser doesn't get this user's copy.
  // @ts-ignore
  expect(await tab.evaluate(async () => { myEmail = 'staff@test.com'; return await _leadsIdbRead(2000); })).toBeNull();
  // Sign-out clears it.
  // @ts-ignore
  await tab.evaluate(async () => { myEmail = 'owner@test.com'; await _leadsIdbClear(); });
  // @ts-ignore
  await expect.poll(() => tab.evaluate(async () => await _leadsIdbRead(2000))).toBeNull();
});

test('Leads shows skeleton rows until the first leads arrive, then the real empty state', async ({ page }) => {
  await setup(page);
  // @ts-ignore
  await page.evaluate(() => { allLeads = []; _leadsEverLoaded = false; renderLeadsList(); });
  await expect(page.locator('#leadsList .leads-skel')).toHaveCount(1);
  await expect(page.locator('#leadsList')).not.toContainText('No leads match');
  // @ts-ignore
  await page.evaluate(() => { _leadsEverLoaded = true; renderLeadsList(); });
  await expect(page.locator('#leadsList .leads-skel')).toHaveCount(0);
});

test('Chats preloads in its hidden frame once the CRM is idle', async ({ page }) => {
  await setup(page);
  expect(await page.locator('#chatsFrame').getAttribute('src')).toBeNull();
  // @ts-ignore
  await page.evaluate(() => { sessionToken = 'tok'; _leadsEverLoaded = true; document.getElementById('app').classList.add('show'); });
  await expect.poll(() => page.locator('#chatsFrame').getAttribute('src'), { timeout: 15000 }).toContain('chats.html?');
});

test('the light app (m.html) starts with skeleton rows, not "Loading…" text', async () => {
  const html = fs.readFileSync(path.resolve(__dirname, '../m.html'), 'utf8');
  expect(html).toMatch(/id="leadList"><div class="sk-list"/);
  expect(html).toMatch(/id="chatsLoading"[^>]*><div class="sk-list"/);
  expect(html).not.toContain('<div class="empty">Loading leads…</div>');
});
