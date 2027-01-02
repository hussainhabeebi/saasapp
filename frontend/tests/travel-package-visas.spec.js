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
  await expect(page.locator('#pkgF_visa')).toHaveText('Visa Services (3)');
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

test('Visa, Umrah group, group fare and special fare forms take photos, video and PDF for WhatsApp', async ({ page }) => {
  await page.route('**/*', (route) => (route.request().url().startsWith('file://') ? route.continue() : route.abort()));
  await page.goto(pageUrl);
  await page.waitForFunction(() => typeof openVisaModal === 'function');
  const out = await page.evaluate(() => {
    // @ts-ignore
    _taVisas = [{ Id: 11, visa_country: 'DUBAI', image_url: 'https://drive.google.com/file/d/AAA/view', video_url: 'https://x.test/v.mp4', pdf_url: 'https://x.test/a.pdf' }];
    // @ts-ignore
    openVisaModal('11');
    const filled = ['visaMediaImg1', 'visaMediaVideo', 'visaMediaPdf'].map((id) => document.getElementById(id).value);
    const v = {};
    // @ts-ignore
    const ok = taCollectMedia('visaMedia', v);
    document.getElementById('visaMediaImg2').value = 'https://drive.google.com/drive/folders/XYZ';
    // @ts-ignore
    const bad = taCollectMedia('visaMedia', {});
    return { filled, ok, v, bad,
      forms: ['umrahMediaImg1', 'gfMediaVideo', 'sfMediaPdf', 'pkgVideoUrl'].map((id) => !!document.getElementById(id)) };
  });
  expect(out.filled).toEqual(['https://drive.google.com/file/d/AAA/view', 'https://x.test/v.mp4', 'https://x.test/a.pdf']);
  expect(out.ok).toBe('');
  expect(out.v).toMatchObject({ image_url: 'https://drive.google.com/file/d/AAA/view', video_url: 'https://x.test/v.mp4', pdf_url: 'https://x.test/a.pdf' });
  expect(out.bad).toMatch(/not a folder/);
  expect(out.forms).toEqual([true, true, true, true]);
});

test('Package Catalogue groups farm stays, desert safaris and dhow cruises; Visa Change is its own tab', async ({ page }) => {
  await page.route('**/*', (route) => (route.request().url().startsWith('file://') ? route.continue() : route.abort()));
  await page.setViewportSize({ width: 1500, height: 1500 });
  await page.goto(pageUrl);
  await page.waitForFunction(() => typeof renderAgencySubPage === 'function');
  await page.evaluate(() => {
    const P = [['MALEHA FARM', 'MALEHA', 1, 150], ['RAK FARM', 'RAS AL KHAIMAH', 1, 200], ['SALALAH NEW YEAR TRIP', 'SALALAH', 4, 999, 'tour', 'international'], ['DESERT SAFARI-100 AED', 'DUBAI', 0, 100],
      ['DESERT SAFARI-110 AED', '', 0, 110], ['MASAFI FARM STAY', 'MASAFI', 1, 150], ['Ajman Farm Helio', 'Ajman', 1, 150], ['FUJAIRAH DIBBA DHOW CRUISE', 'DIBBA', 0, 110]];
    // @ts-ignore
    _taPackages = P.map(([name, destination, nights, sell_price, type = 'custom', region = 'domestic'], i) => ({ Id: i + 1, name, destination, nights, sell_price, type, region, currency: 'AED' }));
    // @ts-ignore
    _taVisas = [{ Id: 11, visa_country: 'DUBAI', entry_type: 'VISIT VISA', status: 'active' }, { Id: 12, visa_country: 'SALAM AIR', entry_type: 'Visit Visa Change By Flight', status: 'active' }];
    let host = document.getElementById('agencyContent');
    if (!host) { host = document.createElement('div'); host.id = 'agencyContent'; document.body.prepend(host); }
    host.style.display = 'block';
    // @ts-ignore
    renderAgencySubPage('packages');
  });
  const grid = page.locator('#pkgGrid'), names = grid.locator('.pkg-name');
  await expect(grid.locator('.pkg-group-hd')).toHaveText(['🏡 Farm Stay (4)', '🐪 Desert Safari (2)', '⛵ Dhow Cruise (1)', '📦 Other Packages (1)']);
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
  await expect(page.locator('#pkgF_farm_stay')).toHaveText('🏡 Farm Stay (4)');
  await page.locator('#pkgF_farm_stay').click();
  await expect(names).toHaveText(['MALEHA FARM', 'RAK FARM', 'MASAFI FARM STAY', 'Ajman Farm Helio']);
  await expect(page.locator('#pkgF_farm_stay')).toHaveClass(/active/);
  await page.locator('#pkgF_desert_safari').click();
  await expect(names).toHaveCount(2);
  await page.locator('#pkgF_visa_change').click();
  await expect(grid.locator('[data-visa-id]')).toHaveCount(1);
  await expect(grid).toContainText('SALAM AIR');
  await page.locator('#pkgF_visa').click();
  await expect(grid).not.toContainText('SALAM AIR');
  await page.locator('#pkgF_all').click();
  await expect(names).toHaveCount(8);
  // The form shows the group as the package's type, so saving keeps it.
  await names.filter({ hasText: 'RAK FARM' }).click();
  await expect(page.locator('#pkgType')).toHaveValue('farm stay');
});
