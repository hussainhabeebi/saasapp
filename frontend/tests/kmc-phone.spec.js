// KMC on phones: the general Leadvyne phone app (m.html), like every other account. KMC's own pages
// open from More → KMC (kmc.html?app=1), and pages opened from the app stay in dashboard.html.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const mUrl = 'file://' + path.resolve(__dirname, '../m.html');
const LEADS = [{ Id: 11, ClientId: '9', Name: 'Asha', Phone: '919800000002', Owner: '', Stage: 'new', Score: 'Hot', Date: new Date().toISOString(), CallLog: '' }];
const client = { client_id: '9', authentik_email: 'owner@kmc.test', client_name: 'Kerala Mountaineering Club', industry: 'travel', ta_enabled: 'Yes', custom_dashboard: 'kmc', team_emails: '', lead_routing: '{}' };

async function open(page) {
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.protocol === 'file:') {
      // KMC's own page is not under test here: a stand-in.
      if (url.pathname.endsWith('/kmc.html')) return route.fulfill({ contentType: 'text/html', body: '<html><body>kmc</body></html>' });
      return route.continue();
    }
    if (url.pathname.endsWith('/session/me')) return route.fulfill({ json: { email: 'owner@kmc.test', client_id: '9', client, session_token: 't' } });
    if (url.pathname.endsWith('/chats/v2/counts')) return route.fulfill({ json: { unread: 0, needs: 0, mine: 0, unassigned: 0 } });
    if (url.pathname.endsWith('/chats/v2/list')) return route.fulfill({ json: { rows: [] } });
    if (/\/tables\/mvg6rcw0ia5qqrx\/records$/.test(url.pathname) && route.request().method() === 'GET') return route.fulfill({ json: { list: LEADS, pageInfo: { isLastPage: true, totalRows: 1 } } });
    return route.abort();
  });
  await page.goto(mUrl);
  await page.evaluate(() => { localStorage.clear(); localStorage.setItem('lv_cid', '9'); localStorage.setItem('lv_session', 't'); });
  await page.goto(mUrl);
}

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

test('a KMC account stays in the phone app; More → KMC opens its pages; More pages stay in the dashboard', async ({ page }) => {
  await open(page);
  await page.locator('#nav [data-tab="more"]').click();
  await expect(page.locator('#moreList .group-t', { hasText: 'KMC' })).toBeVisible();
  await page.waitForTimeout(500); // after /session/me: no redirect to kmc.html
  await expect(page).toHaveURL(/m\.html/);
  await expect(page.locator('#moreList .item', { hasText: 'Enquiry pipeline' })).toBeVisible();

  await page.locator('#moreList .item', { hasText: 'Passenger ledger' }).click();
  await page.waitForURL(/kmc\.html\?app=1#ledger/);

  await page.goto(mUrl);
  await page.evaluate(() => openCrm('leads'));
  await page.waitForURL(/dashboard\.html/);
  await page.waitForTimeout(800);
  await expect(page).toHaveURL(/dashboard\.html/);
});
