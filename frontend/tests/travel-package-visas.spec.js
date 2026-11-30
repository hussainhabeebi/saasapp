// Agency → Package Catalogue → Visa: the Visa Catalogue's visas (the same list the WhatsApp bot and
// menu offer), plus any older "Visa Package" packages. Hermetic file:// load, network blocked.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pageUrl = 'file://' + path.resolve(__dirname, '../travel-agency.html') + '?client=7&token=t';

test('Package Catalogue → Visa shows the Visa Catalogue', async ({ page }) => {
  await page.route('**/*', (route) => (route.request().url().startsWith('file://') ? route.continue() : route.abort()));
  await page.goto(pageUrl);
  await page.waitForFunction(() => typeof renderAgencySubPage === 'function');
  await page.evaluate(() => {
    // @ts-ignore
    _taPackages = [{ Id: 1, name: 'Baku 4N', type: 'tour', destination: 'Baku', nights: 4 }, { Id: 2, name: 'Old Oman visa pack', type: 'visa' }];
    // @ts-ignore
    _taVisas = [
      { Id: 11, visa_country: 'DUBAI', visa_type: 'single_entry', duration: '60_days', entry_type: 'VISIT VISA', processing_time: '1-3 Working Days', adult_price: 460, currency: 'AED', status: 'active' },
      { Id: 12, visa_country: 'DUBAI', visa_type: 'single_entry', duration: '30_days', entry_type: 'VISIT VISA', adult_price: 350, currency: 'AED', status: 'active' },
    ];
    let host = document.getElementById('agencyContent');
    if (!host) { host = document.createElement('div'); host.id = 'agencyContent'; document.body.prepend(host); }
    host.style.display = 'block';
    // @ts-ignore
    renderAgencySubPage('packages');
  });
  await expect(page.locator('#pkgF_visa')).toHaveText('Visa (3)');
  await page.locator('#pkgF_visa').click();
  const grid = page.locator('#pkgGrid');
  await expect(grid).toContainText('Visa Catalogue');
  await expect(grid.locator('[data-visa-id]')).toHaveCount(2);
  await expect(grid).toContainText('DUBAI · Single Entry');
  await expect(grid).toContainText('60 Days');
  await expect(grid).toContainText('AED 460');
  await expect(grid).toContainText('Old Oman visa pack');
  await expect(grid).not.toContainText('Baku');
  // A visa card opens the same Visa editor as Visa Catalogue.
  await grid.locator('[data-visa-id="11"]').click();
  await expect(page.locator('#visaCountry')).toHaveValue('DUBAI');
});
