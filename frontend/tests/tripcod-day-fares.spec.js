// Weekday / weekend fares on the package form: Tripcod Travels and Solutions only.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WORKER = 'https://leadvyne-api-proxy.leadvyne.workers.dev';
const PKG = { Id: 11, client_id: '7', name: 'Hatta Farm Stay', type: 'farm stay', currency: 'AED', sell_price: 700, weekday_price: 800, weekend_price: 1200 };

async function open(page, client_name) {
  const seen = { columns: [], saved: null };
  await page.route('**/*', async route => {
    const req = route.request(), url = req.url();
    if (url.startsWith('file://')) return route.continue();
    if (!url.startsWith(WORKER)) return route.abort();
    const u = new URL(url);
    if (u.pathname.endsWith('/records/7')) return route.fulfill({ json: { Id: 7, client_name, ta_enabled: 'Yes', ta_table_ids: JSON.stringify({ packages: 'tp', bookings: 'tb', cases: 'tc', itineraries: 'ti', umrah_groups: 'tu' }) } });
    if (u.pathname.endsWith('/meta/tables/tp')) return route.fulfill({ json: { columns: [{ title: 'name' }] } });
    if (u.pathname.endsWith('/meta/tables/tp/columns')) { seen.columns.push(req.postDataJSON().title); return route.fulfill({ json: {} }); }
    if (u.pathname.includes('/meta/')) return route.fulfill({ status: 404, json: { msg: 'Not found' } });
    if (u.pathname.endsWith('/tables/tp/records')) {
      if (req.method() === 'PATCH') { seen.saved = req.postDataJSON(); return route.fulfill({ json: { Id: 11 } }); }
      return route.fulfill({ json: { list: [PKG] } });
    }
    return route.fulfill({ json: { list: [] } });
  });
  await page.goto('file://' + path.resolve(__dirname, '../travel-agency.html') + '?client=7&token=t&embed=1&shell=travel&tab=packages', { waitUntil: 'domcontentloaded' });
  await page.locator('.pkg-card').click();
  await expect(page.locator('#pkgName')).toHaveValue('Hatta Farm Stay');
  return seen;
}

test('Tripcod: both fares show on the card and the form, and save', async ({ page }) => {
  const seen = await open(page, 'Tripcod Travels and Solutions');
  await expect(page.locator('.pkg-card')).toContainText('AED 800/ person · Weekday');
  await expect(page.locator('.pkg-card')).toContainText('AED 1,200/ person · Weekend');
  await expect(page.locator('#pkgWeekdayPrice')).toHaveValue('800');
  await expect(page.getByLabel('Weekday Price / night')).toBeVisible();
  await expect(page.getByLabel('Weekend Price / night')).toBeVisible();
  await page.fill('#pkgWeekendPrice', '1300');
  await page.click('#savePkgBtn');
  await expect(page.locator('#savePkgMsg')).toHaveText('✓ Saved');
  expect(seen.saved).toMatchObject({ weekday_price: 800, weekend_price: 1300, sell_price: 700 });
  expect(seen.columns).toEqual(expect.arrayContaining(['weekday_price', 'weekend_price']));
});

test('another account: no extra fields, and nothing extra saved', async ({ page }) => {
  const seen = await open(page, 'Sky Travels');
  await expect(page.locator('.pkg-card')).toContainText('AED 700');
  await expect(page.locator('#pkgWeekdayPrice')).toBeHidden();
  await expect(page.locator('#pkgWeekendPrice')).toBeHidden();
  await page.click('#savePkgBtn');
  await expect(page.locator('#savePkgMsg')).toHaveText('✓ Saved');
  expect(seen.saved).not.toHaveProperty('weekday_price');
  expect(seen.columns).not.toContain('weekday_price');
});
