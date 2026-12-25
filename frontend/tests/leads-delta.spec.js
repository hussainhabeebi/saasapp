// Light refresh (dashboard.html _leadsDelta, Worker GET /leads/changes): after one full read, a
// refresh fetches only the leads changed since the last check, by Id, through the lead list.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dashboardUrl = 'file://' + path.resolve(__dirname, '../dashboard.html');
const base = (Id) => ({ Id, ClientId: '7', Name: 'Lead ' + Id, Phone: '97150000000' + Id, Stage: 'new', Date: new Date(Date.now() - Id * 60000).toISOString() });

async function setup(page) {
  const st = { leads: [1, 2, 3, 4, 5].map(base), changes: [], full: 0, byId: [], cursorCalls: 0 };
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.protocol === 'file:') return route.continue();
    if (url.pathname === '/leads/changes') {
      if (!url.searchParams.get('since')) { st.cursorCalls++; return route.fulfill({ json: { cursor: 'c' + st.cursorCalls } }); }
      const next = st.changes.shift() || { cursor: 'cx', changed: [], removed: [] };
      return next.status ? route.fulfill({ status: next.status, json: {} }) : route.fulfill({ json: next });
    }
    if (/\/records$/.test(url.pathname)) {
      const where = url.searchParams.get('where') || '';
      const ids = /\(Id,in,([\d,]+)\)/.exec(where);
      if (ids) { st.byId.push(ids[1]); const want = ids[1].split(',').map(Number); return route.fulfill({ json: { list: st.leads.filter((l) => want.includes(l.Id)), pageInfo: { isLastPage: true } } }); }
      st.full++;
      return route.fulfill({ json: { list: st.leads, pageInfo: { isLastPage: true } } });
    }
    return route.fulfill({ json: {} });
  });
  await page.goto(dashboardUrl, { waitUntil: 'domcontentloaded' });
  // @ts-ignore
  await page.evaluate(() => { sessionStorage.clear(); clientId = '7'; clientRecord = { client_name: 'Test' }; _leadsWanted = true; });
  // @ts-ignore
  await page.evaluate(() => loadAll(true, true));
  // @ts-ignore
  await expect.poll(() => page.evaluate(() => allLeads.length)).toBe(5);
  // @ts-ignore
  await expect.poll(() => page.evaluate(() => _leadsCursor)).toBeTruthy();
  // The page's own start-up loads can land late on a slow machine: wait until reads have stopped
  // for a second, then count from here (the refreshes under test only).
  for (let last = -1, t = Date.now(); Date.now() - t < 15000;) { if (st.full === last) break; last = st.full; await page.waitForTimeout(1000); }
  st.full = 0; st.byId = [];
  return st;
}
// @ts-ignore
const ids = (page) => page.evaluate(() => allLeads.map((l) => l.Id).sort((a, b) => a - b));

test('a refresh fetches only the changed leads: edits applied, new ones added, removed and no-longer-mine ones dropped', async ({ page }) => {
  const st = await setup(page);
  st.leads = st.leads.filter((l) => l.Id !== 3).map((l) => (l.Id === 2 ? { ...l, Stage: 'won' } : l)).concat(base(6));
  st.changes.push({ cursor: 'c2', changed: [2, 6, 4], removed: [3] });
  st.leads = st.leads.filter((l) => l.Id !== 4);   // 4 was reassigned away: not returned for me any more
  // @ts-ignore
  await page.evaluate(() => loadAll(true, true));
  await expect.poll(() => ids(page)).toEqual([1, 2, 5, 6]);
  // @ts-ignore
  expect(await page.evaluate(() => allLeads.find((l) => l.Id === 2).Stage)).toBe('won');
  // @ts-ignore
  expect(await page.evaluate(() => allLeads[0].Id)).toBe(6);   // newest first
  expect(st.full).toBe(0);
  expect(st.byId).toEqual(['2,6,4']);
  // @ts-ignore
  expect(await page.evaluate(() => _leadsCursor)).toBe('c2');
});

test('nothing changed → no lead request at all; server busy → the list stays, no full reload', async ({ page }) => {
  const st = await setup(page);
  st.changes.push({ cursor: 'c2', changed: [], removed: [] }, { status: 503 });
  // @ts-ignore
  await page.evaluate(() => loadAll(true, true));
  // @ts-ignore
  await page.evaluate(() => loadAll(true, true));
  expect(st.full).toBe(0); expect(st.byId).toEqual([]);
  expect(await ids(page)).toEqual([1, 2, 3, 4, 5]);
  // @ts-ignore
  expect(await page.evaluate(() => _leadsCursor)).toBe('c2');
});

test('the Worker asks for the full list (too many changes) → the whole list is read again', async ({ page }) => {
  const st = await setup(page);
  st.changes.push({ full: true, cursor: 'c9' });
  st.leads = st.leads.concat(base(7));
  // @ts-ignore
  await page.evaluate(() => loadAll(true, true));
  await expect.poll(() => st.full).toBeGreaterThanOrEqual(1);
  await expect.poll(() => ids(page)).toEqual([1, 2, 3, 4, 5, 7]);
});
