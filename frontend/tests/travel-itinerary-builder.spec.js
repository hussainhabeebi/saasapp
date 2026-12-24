// Agency → Itineraries: the detailed builder (trip facts, per-day details, adult/child rates) and
// child rates on Send Quotation. Hermetic file:// load with every network request blocked; the
// builder, PDF and line-item functions are driven directly since there's no NocoDB behind them.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pageUrl = 'file://' + path.resolve(__dirname, '../travel-agency.html') + '?client=7&token=t';

async function open(page) {
  await page.route('**/*', (route) => (route.request().url().startsWith('file://') ? route.continue() : route.abort()));
  await page.goto(pageUrl);
  await page.waitForFunction(() => typeof openItinModal === 'function');
}

test('builder keeps per-day details and shows the adult + child total', async ({ page }) => {
  await open(page);
  await page.evaluate(() => openItinModal(null, {
    title: 'Hyderabad Bus Package', from_date: '2026-11-14', currency: 'INR',
    adults: 2, children: 1, adult_price: 15000, child_price: 9000,
    days: [{ day_no: 1, title: 'Arrival', items: [] }, { day_no: 2, title: 'City tour', items: [] }],
  }));
  await expect(page.locator('#itinRateTotal')).toHaveText('Estimated total: 2 × Adult @ INR 15,000 + 1 × Child (with bed) @ INR 9,000 = INR 39,000');
  await expect(page.locator('#itinDaysList')).toContainText('Sat, 14 Nov 2026');
  await page.locator('#itinDaysList textarea').first().fill('Reach Hyderabad, check in.');
  await page.locator('#itinDaysList input[placeholder^="Overnight"]').first().fill('Hotel Sitara');
  await page.locator('#itinDaysList label:has-text("Breakfast") input').first().check();
  await page.getByTitle('Move down').first().click();
  const days = await page.evaluate(() => _itinDays);
  expect(days.map((d) => [d.day_no, d.title])).toEqual([[1, 'City tour'], [2, 'Arrival']]);
  expect(days[1]).toMatchObject({ description: 'Reach Hyderabad, check in.', overnight: 'Hotel Sitara', meals: ['B'] });
});

test('quotation line items add child and infant rows after the adult row', async ({ page }) => {
  await open(page);
  const { rows, subtotal } = await page.evaluate(() => sqBuildLineItems(
    { type: 'package', rec: { name: 'HYDERABAD BUSS PACKAGE', inclusions: '[]' } }, 'package', 15000, 'INR', 2,
    [{ label: 'Child (with bed)', price: 9000, count: 1 }, { label: 'Infant', price: 2000, count: 1 }]));
  expect(rows.map((r) => [r.desc, r.persons, r.total])).toEqual([
    ['HYDERABAD BUSS PACKAGE — Adult', 2, 30000],
    ['HYDERABAD BUSS PACKAGE — Child (with bed)', 1, 9000],
    ['HYDERABAD BUSS PACKAGE — Infant', 1, 2000],
  ]);
  expect(subtotal).toBe(41000);
});

test('full itinerary PDF renders the detailed trip with its price table', async ({ page }) => {
  await open(page);
  const pages = await page.evaluate(async () => {
    clientRecord = { client_name: 'Test Travels' };
    await loadJsPdf();
    const it = {
      title: 'Hyderabad Bus Package', destination: 'Hyderabad', from_date: '2026-11-14', to_date: '2026-11-16', nights: 2,
      departure_city: 'Kozhikode', hotel_category: '3 Star', meal_plan: 'Breakfast (CP)', transport: 'AC bus',
      adults: 2, children: 1, currency: 'INR', adult_price: 15000, child_price: 9000,
      inclusions: '["Hotel","Breakfast"]', exclusions: '["Entry tickets"]',
      days: [{ day_no: 1, title: 'Arrival', description: 'Reach Hyderabad.', meals: ['B'], overnight: 'Hotel Sitara',
        image_links: ['https://drive.google.com/drive/folders/abc123'],
        items: [{ type: 'activity', time: '16:00', description: 'Charminar' }] }],
    };
    const doc = itinBuildFullPdfDoc({ Name: 'Test' }, it, 'ITN-0001');
    return { n: doc.getNumberOfPages(), out: doc.output() };
  });
  expect(pages.n).toBeGreaterThan(0);
  expect(pages.out).toContain('drive.google.com/drive/folders/abc123');
});

test('manual builder keeps per-day Google Drive photo links and shares them', async ({ page }) => {
  await open(page);
  await page.evaluate(() => openItinModal(null, {
    title: 'Hyderabad Bus Package', from_date: '2026-11-14', currency: 'INR',
    days: [{ day_no: 1, title: 'Arrival', items: [] }, { day_no: 2, title: 'City tour', items: [] }],
  }));
  const link = 'https://drive.google.com/drive/folders/abc123';
  await page.locator('#itinImgLink1').fill(link);
  await page.locator('#itinImgLink1').press('Enter');
  await expect(page.locator('#itinDaysList a[href="' + link + '"]')).toHaveCount(1);
  await page.locator('#itinImgLink0').fill('not a link');
  await page.locator('#itinDaysList button:has-text("+ Add link")').first().click();
  await expect(page.locator('#itinImgLinkMsg0')).toContainText('https://');
  const days = await page.evaluate(() => _itinDays);
  expect(days[0].image_links || []).toEqual([]);
  expect(days[1].image_links).toEqual([link]);
  const wa = await page.evaluate(() => itinWaText({ title: 'T', days: _itinDays }));
  expect(wa).toContain('📷 Photos: ' + link);
  await page.getByTitle('Remove link').click();
  expect(await page.evaluate(() => _itinDays[1].image_links)).toEqual([]);
});

test('package editor waits for the fresh copy so a stale snapshot cannot blank saved photos', async ({ page }) => {
  await open(page);
  const photo = await page.evaluate(async () => {
    _taPackages = [{ Id: 5, name: 'Old', image_url: '' }];
    _taFresh = false;
    let done;
    _taFreshPromise = new Promise((r) => { done = r; });
    openPkgModal(5);
    const before = $id('pkgImage1').value;
    _taPackages = [{ Id: 5, name: 'Old', image_url: 'https://drive.google.com/file/d/1AbC/view' }];
    _taFresh = true; done(); await _taFreshPromise; await new Promise((r) => setTimeout(r, 0));
    return { before, after: $id('pkgImage1').value };
  });
  expect(photo).toEqual({ before: '', after: 'https://drive.google.com/file/d/1AbC/view' });
});

test('day photo links (Drive files) are drawn as images in the itinerary PDF; folders stay links', async ({ page }) => {
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const asked = [];
  await page.route('**/*', (route) => {
    const u = route.request().url();
    if (u.startsWith('file://')) return route.continue();
    if (u.includes('/travel/drive-image')) { asked.push(new URL(u).searchParams.get('id')); return route.fulfill({ json: { data_url: png } }); }
    if (u.startsWith('https://upload.wikimedia.org/')) return route.fulfill({ body: Buffer.from(png.split(',')[1], 'base64'), contentType: 'image/png' });
    return route.abort();
  });
  await page.goto(pageUrl);
  await page.waitForFunction(() => typeof openItinModal === 'function');
  const r = await page.evaluate(async () => {
    clientRecord = { client_name: 'Test Travels' };
    await loadJsPdf();
    const it = await itinWithAutoImages({ title: 'T', from_date: '2026-11-14', days: [{ day_no: 1, title: 'Arrival',
      items: [{ type: 'activity', description: 'Charminar', image: 'https://upload.wikimedia.org/charminar.png' }],
      image_links: ['https://drive.google.com/file/d/FILEID12345/view?usp=sharing', 'https://drive.google.com/drive/folders/FOLDER12345'] }] });
    const out = itinBuildFullPdfDoc({ Name: 'Test' }, it, 'ITN-0001').output();
    if (!/^data:image\/jpeg;base64,/.test(it.days[0].items[0].image)) return 'linked place photo was not fetched for the PDF';
    return { photos: it.days[0].photo_images.map((p) => p.url), hasImage: /\/Subtype \/Image/.test(out), folderLink: out.includes('FOLDER12345'), fileLink: out.includes('FILEID12345') };
  });
  expect(asked).toEqual(['FILEID12345']);
  expect(r).toEqual({ photos: ['https://drive.google.com/file/d/FILEID12345/view?usp=sharing'], hasImage: true, folderLink: true, fileLink: true });
});

test('✨ AI Itinerary on a package opens the builder with the drafted days and shrunk photos', async ({ page }) => {
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  let sent = null;
  await page.route('**/*', (route) => {
    const r = route.request(); const u = r.url();
    if (u.startsWith('file://')) return route.continue();
    if (u.includes('/travel/ai-itinerary')) {
      sent = JSON.parse(r.postData());
      return route.fulfill({ json: { days: [
        { day_no: 1, title: 'Arrival & Charminar', description: 'Reach Hyderabad.', overnight: 'Hyderabad', meals: ['D'], image_links: ['https://drive.google.com/file/d/PKG1/view'],
          items: [{ type: 'activity', time: '16:00', description: 'Visit Charminar', image: 'https://upload.wikimedia.org/charminar.png' }] },
        { day_no: 2, title: 'Departure', description: '', overnight: '', meals: ['B'], image_links: [], items: [] },
      ] } });
    }
    return route.abort();
  });
  await page.goto(pageUrl);
  await page.waitForFunction(() => typeof pkgAiItinerary === 'function');
  await page.evaluate(() => {
    _taPackages = [{ Id: 9, name: 'Hyderabad Bus Package', destination: 'Hyderabad', nights: 1, sell_price: 15000, currency: 'INR', image_url: 'https://drive.google.com/file/d/PKG1/view' }];
    document.body.insertAdjacentHTML('beforeend', `<div id="cardHost">${renderPkgCard(_taPackages[0])}</div>`);
  });
  await page.locator('#cardHost button:has-text("AI Itinerary")').click();
  // Traveller profile first: pax mix, kids' ages, pace, interests and the route go to the AI.
  await expect(page.locator('#aiItinTitle')).toHaveText('✨ AI Itinerary — Hyderabad Bus Package');
  await page.locator('#aiItinAdults').fill('2');
  await page.locator('#aiItinChildren').fill('1');
  await page.locator('#aiItinAges').fill('7');
  await page.locator('#aiItinPace').selectOption('relaxed');
  await page.locator('#aiItinInterests label', { hasText: 'Food' }).click();
  await page.locator('#aiItinInterestsMore').fill('Biryani, Pearls');
  await page.locator('#aiItinDests').fill('Hyderabad 1N\n');
  await page.locator('#aiItinDraftBtn').click();
  await expect(page.locator('#itinModalTitle')).toHaveText('New Itinerary');
  await expect(page.locator('#modalAiItin')).not.toHaveClass(/open/);
  await expect(page.locator('#itinTitle')).toHaveValue('Hyderabad Bus Package');
  await expect(page.locator('#itinChildren')).toHaveValue('1');
  expect(sent.package).toMatchObject({ name: 'Hyderabad Bus Package', destination: 'Hyderabad', nights: 1 });
  expect(sent.traveller).toEqual({ adults: '2', children: '1', infants: '', child_ages: '7', pace: 'relaxed',
    interests: ['Food', 'Biryani', 'Pearls'], destinations: ['Hyderabad 1N'] });
  const days = await page.evaluate(() => _itinDays);
  expect(days.map((d) => d.title)).toEqual(['Arrival & Charminar', 'Departure']);
  expect(days[0].items[0].image).toBe('https://upload.wikimedia.org/charminar.png');
  expect(days[0].image_links).toEqual(['https://drive.google.com/file/d/PKG1/view']);
  await expect(page.locator('#itinDaysList input[placeholder^="e.g. flight"]').first()).toHaveValue('Visit Charminar');
  await expect(page.locator('#aiItinDraftBtn')).toBeEnabled();
});

test('✨ AI Itinerary: the day plan in the package notes goes to the builder as written', async ({ page }) => {
  let sent = null;
  await page.route('**/*', (route) => {
    const u = route.request().url();
    if (u.startsWith('file://')) return route.continue();
    if (u.includes('/travel/ai-itinerary')) { sent = JSON.parse(route.request().postData());
      return route.fulfill({ json: { source: 'given', notes: 'Bring boots', missing: [], days: [{ day_no: 1, title: 'Kathmandu', items: [{ type: 'activity', description: 'Rest day', image: '' }] }, { day_no: 2, title: 'Lukla', items: [] }] } }); }
    return route.abort();
  });
  await page.goto(pageUrl);
  await page.waitForFunction(() => typeof pkgAiItinerary === 'function');
  await page.evaluate(() => { _taPackages = [{ Id: 9, name: 'EBC', destination: 'Nepal', nights: 5, notes: 'Bring boots\nDay 1: Kathmandu\nRest day\nDay 2: Lukla' }, { Id: 10, name: 'Bali', nights: 3, notes: 'Full day tours' }]; pkgAiItinerary(10); });
  await expect(page.locator('#aiItinPlan')).toHaveValue('');
  await page.evaluate(() => pkgAiItinerary(9));
  await expect(page.locator('#aiItinPlan')).toHaveValue(/Day 1: Kathmandu/);
  await page.locator('#aiItinDraftBtn').click();
  await expect(page.locator('#itinModalTitle')).toHaveText('New Itinerary');
  await expect.poll(() => page.evaluate(() => [_itinDays.map((d) => d.title), $id('itinNotes').value])).toEqual([['Kathmandu', 'Lukla'], 'Bring boots']);
  expect(sent.plan).toContain('Day 2: Lukla');
});

test('a rejected itinerary save shows NocoDB\'s reason, not just the status', async ({ page }) => {
  await page.route('**/*', (route) => {
    const r = route.request(); const u = r.url();
    if (u.startsWith('file://')) return route.continue();
    if (u.includes('/meta/tables/')) return route.fulfill({ json: { columns: [] } });
    if (r.method() === 'POST' && u.includes('/columns')) return route.fulfill({ json: {} });
    if (r.method() === 'POST') return route.fulfill({ status: 422, json: { msg: 'Data too long for column days' } });
    return route.abort();
  });
  await page.goto(pageUrl);
  await page.waitForFunction(() => typeof openItinModal === 'function');
  await page.evaluate(() => {
    clientRecord = { ta_table_ids: JSON.stringify({ packages: 'p', bookings: 'b', cases: 'c', itineraries: 'i', umrah_groups: 'u' }) };
    openItinModal(null, { title: 'T', days: [{ day_no: 1, title: 'A', items: [] }] });
  });
  await page.evaluate(() => saveItin());
  await expect(page.locator('#saveItinMsg')).toHaveText('Error: HTTP 422: Data too long for column days');
});

test('Send Quotation lead list filters by channel, source, category and chat-linked', async ({ page }) => {
  await open(page);
  const names = await page.evaluate(() => {
    _taPackages = [{ Id: 1, name: 'Hyderabad', sell_price: 100 }];
    allLeads = [
      { Id: 1, Name: 'Asha', Phone: '971500000001', ConversationID: '11', CreatedVia: 'chatwoot', ServiceCategory: 'Packages', Stage: 'new' },
      { Id: 2, Name: 'Insta', Phone: 'ig:123', Channel: 'instagram', ConversationID: '12', ServiceCategory: 'Visa', Stage: 'new' },
      { Id: 3, Name: 'Walkin', Phone: '971500000003', CreatedVia: 'manual', ServiceCategory: 'Packages', Stage: 'new' },
    ];
    document.body.insertAdjacentHTML('beforeend', `<div id="host">${renderItinSendQuote()}</div>`);
    sqFilterLeads();
    const rows = () => _sqFilteredLeads.map((l) => l.Name);
    const set = (id, v) => { $id(id).value = v; sqFilterLeads(); };
    const out = { all: rows() };
    set('sqChannelFilter', 'instagram'); out.instagram = rows(); set('sqChannelFilter', '');
    set('sqSourceFilter', 'manual'); out.manual = rows(); set('sqSourceFilter', '');
    set('sqCategoryFilter', 'Packages'); out.packages = rows(); set('sqCategoryFilter', '');
    $id('sqChatOnly').checked = true; sqFilterLeads(); out.chat = rows();
    out.channelOptions = [...$id('sqChannelFilter').options].map((o) => o.textContent);
    return out;
  });
  expect(names).toEqual({
    all: ['Asha', 'Insta', 'Walkin'], instagram: ['Insta'], manual: ['Walkin'], packages: ['Asha', 'Walkin'], chat: ['Asha', 'Insta'],
    channelOptions: ['All channels', '📷 Instagram', '— No chat', '💬 WhatsApp'],
  });
});

test('Send Quotation: "Chatted in 24h" selects every chat-linked lead who wrote in the last day', async ({ page }) => {
  await open(page);
  const r = await page.evaluate(() => {
    const ago = (h) => new Date(Date.now() - h * 3600000).toISOString();
    _taPackages = [{ Id: 1, name: 'Hyderabad', sell_price: 100 }];
    allLeads = [
      { Id: 1, Name: 'Recent', Phone: '9715001', ConversationID: '11', LastCustomerMsgAt: ago(2), Stage: 'new' },
      { Id: 2, Name: 'Yesterday-ish', Phone: '9715002', ConversationID: '12', LastMsgAt: ago(20), Stage: 'quoted' },
      { Id: 3, Name: 'Old', Phone: '9715003', ConversationID: '13', LastCustomerMsgAt: ago(50), Stage: 'new' },
      { Id: 4, Name: 'NoChat', Phone: '9715004', LastCustomerMsgAt: ago(1), Stage: 'new' },
    ];
    document.body.insertAdjacentHTML('beforeend', `<div id="host">${renderItinSendQuote()}</div>`);
    sqFilterLeads();
    $id('sqStageFilter').value = 'quoted'; sqFilterLeads();
    sqSelectChatted24h();
    const out = { shown: _sqFilteredLeads.map((l) => l.Name), selected: [..._sqSelectedIds].sort(), count: $id('sqMatchCount').textContent };
    $id('sqRecentFilter').value = '72'; $id('sqChatOnly').checked = false; sqFilterLeads();
    out.threeDays = _sqFilteredLeads.map((l) => l.Name);
    return out;
  });
  expect(r).toEqual({ shown: ['Recent', 'Yesterday-ish'], selected: ['1', '2'], count: '2 of 4 leads match', threeDays: ['Recent', 'Yesterday-ish', 'Old', 'NoChat'] });
});

// Wikipedia search results keyed by query word, served to the browser-side photo finder.
async function mockWiki(page, png) {
  await page.route('**/*', (route) => {
    const u = route.request().url();
    if (u.startsWith('file://')) return route.continue();
    if (u.startsWith('https://en.wikipedia.org/w/api.php')) {
      const q = decodeURIComponent(new URL(u).searchParams.get('gsrsearch')).toLowerCase();
      const title = q.includes('charminar') ? 'Charminar' : q.includes('golconda') ? 'Golconda Fort' : q.includes('hyderabad') ? 'Hyderabad' : 'Unrelated Page';
      return route.fulfill({ json: { query: { pages: [{ index: 1, title, thumbnail: { source: `https://upload.wikimedia.org/${title.replace(' ', '_')}.png` } }] } } });
    }
    if (u.startsWith('https://upload.wikimedia.org/')) {
      const img = u.includes('Hyderabad') ? PNG_B : png; // distinct pixels so jsPDF keeps them as separate images
      return route.fulfill({ body: Buffer.from(img.split(',')[1], 'base64'), contentType: 'image/png' });
    }
    return route.abort();
  });
}
const PNG_B = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGM4IWcDAALUASNyYth2AAAAAElFTkSuQmCC';
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

test('📷 Find photos fills every day without one from Wikipedia, then the city photo', async ({ page }) => {
  await mockWiki(page, PNG);
  await page.goto(pageUrl);
  await page.waitForFunction(() => typeof openItinModal === 'function');
  await page.evaluate(() => openItinModal(null, { title: 'Hyderabad', destination: 'Hyderabad', days: [
    { day_no: 1, title: 'Arrival', overnight: 'Hyderabad', items: [{ type: 'activity', description: 'Visit Charminar', image: '' }] },
    { day_no: 2, title: 'Fort', items: [{ type: 'activity', description: 'Explore the historic Golconda Fort', image: '' }] },
    { day_no: 3, title: 'Shopping', overnight: 'Hyderabad', items: [{ type: 'activity', description: 'Laad Bazaar shopping', image: '' }] },
    { day_no: 4, title: 'Departure', items: [] },
  ] }));
  await page.locator('#itinFindPhotosBtn').click();
  await expect(page.locator('#itinFindPhotosMsg')).toHaveText('Added 3 photos.');
  const imgs = await page.evaluate(() => _itinDays.map((d) => (d.items[0] || {}).image || ''));
  expect(imgs).toEqual(['https://upload.wikimedia.org/Charminar.png', 'https://upload.wikimedia.org/Golconda_Fort.png', 'https://upload.wikimedia.org/Hyderabad.png', '']);
  await expect(page.locator('#itinDaysList img[src="https://upload.wikimedia.org/Charminar.png"]')).toHaveCount(1);
});

test('PDF format is saved per itinerary and drives the PDF: cover + day photo, compact has none', async ({ page }) => {
  await mockWiki(page, PNG);
  await page.goto(pageUrl);
  await page.waitForFunction(() => typeof openItinModal === 'function');
  const r = await page.evaluate(async () => {
    clientRecord = { client_name: 'Test Travels' };
    await loadJsPdf();
    openItinModal(null, { title: 'Hyderabad', destination: 'Hyderabad', days: [{ day_no: 1, title: 'Arrival', items: [{ type: 'activity', description: 'Charminar', image: 'https://upload.wikimedia.org/Charminar.png' }] }] });
    itinSetFormat('layout', 'photo'); itinSetFormat('color', '#aa3366');
    await itinAutoCover();
    const rec = itinFormRecord();
    const images = async (layout) => {
      const it = { ...rec, days: JSON.parse(rec.days), pdf_format: JSON.stringify({ ...JSON.parse(rec.pdf_format), layout }) };
      const out = itinBuildFullPdfDoc({ Name: 'T' }, await itinWithAutoImages(it), 'ITN-1').output();
      return (out.match(/\/Subtype \/Image/g) || []).length;
    };
    return { format: JSON.parse(rec.pdf_format), photo: await images('photo'), classic: await images('classic'), compact: await images('compact') };
  });
  expect(r.format).toEqual({ layout: 'photo', color: '#aa3366', cover: 'https://upload.wikimedia.org/Hyderabad.png' });
  expect(r.photo).toBeGreaterThanOrEqual(2);
  expect(r.classic).toBeGreaterThanOrEqual(2);
  expect(r.compact).toBe(0);
});
