// Live Agency → ⚙️ Travel Settings: one page with tabs for live fares & booking, currency, the
// WhatsApp menu and itineraries (worker /live-travel/travel-settings and the existing endpoints).
// Hermetic file:// load; the worker API is stubbed.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pageUrl = 'file://' + path.resolve(__dirname, '../live-travel-agency.html') + '?client=7&token=t';
const bootstrap = { suppliers: [], searches: [], quotes: [], bookings: [], service_requests: [], wallet: [], wallet_entries: [], agents: [], commissions: [], currency_settings: { default_currency: 'AED' }, supported_currencies: [] };

test('live fares & booking: load, preview the chosen style and save only those fields — fare settings load, preview the chosen style and save only the live-fare fields', async ({ page }) => {
  let saved = null;
  await page.route('**/*', async (route) => {
    const url = route.request().url();
    if (url.startsWith('file://')) return route.continue();
    if (url.endsWith('/live-travel/bootstrap')) return route.fulfill({ json: bootstrap });
    if (url.endsWith('/live-travel/travel-settings')) {
      if (route.request().method() === 'PUT') { saved = JSON.parse(route.request().postData() || '{}'); return route.fulfill({ json: { itin_share_pdf: true, itin_auto_images: true, ...saved } }); }
      return route.fulfill({ json: { itin_share_pdf: true, itin_auto_images: true, lt_show_fares: true, lt_fare_options: 2, lt_fare_style: 'classic', lt_online_booking: true } });
    }
    return route.abort();
  });
  await page.goto(pageUrl);
  await page.getByRole('button', { name: '⚙️ Travel Settings' }).click();
  await expect(page.locator('#fsBooking')).toHaveValue('1');

  await expect(page.locator('#fsCount')).toHaveValue('2');
  await expect(page.locator('#fsStyle')).toHaveValue('classic');
  await expect(page.locator('#fsPreview')).toContainText('Departs 21:45, arrives 00:25');
  await page.selectOption('#fsStyle', 'highlighted');
  await expect(page.locator('#fsPreview')).toContainText('🕗 21:45 → 00:25 (+1)');
  await expect(page.locator('#fsPreview')).toContainText('💰 Cheapest');
  await page.selectOption('#fsShow', '0');
  await expect(page.locator('#fsPreview')).not.toContainText('INR');
  await page.selectOption('#fsShow', '1');
  await page.selectOption('#fsCount', '3');
  // The payment QR links show only while online booking is disabled.
  await expect(page.locator('#fsQrBox')).toBeHidden();
  await page.selectOption('#fsBooking', '0');
  await expect(page.locator('#fsQrBox')).toBeVisible();
  await page.fill('#fsQr1Label', 'UPI');
  await page.fill('#fsQr1Url', 'https://drive.google.com/file/d/QRDRIVE1234/view?usp=sharing');
  await expect(page.locator('#fsQr1Img')).toHaveAttribute('src', 'https://drive.google.com/thumbnail?id=QRDRIVE1234&sz=w200');
  await expect(page.locator('#fsQr2Img')).toBeHidden();
  await page.screenshot({ path: test.info().outputPath('settings.png') });
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.locator('#fsMsg')).toContainText('Saved');
  expect(saved).toEqual({ lt_show_fares: true, lt_fare_options: 3, lt_fare_style: 'highlighted', lt_online_booking: false,
    lt_airline_variety: true, lt_one_fare_per_flight: true,
    lt_direct_list: false, lt_direct_only: false, lt_date_picker: false, lt_passport_details: false,
    lt_min_markup_pax: 0, lt_min_markup_currency: 'AED',
    lt_pay_qr_1_label: 'UPI', lt_pay_qr_1_url: 'https://drive.google.com/file/d/QRDRIVE1234/view?usp=sharing', lt_pay_qr_2_label: '', lt_pay_qr_2_url: '' });
});

test('optional WhatsApp chat extras are off by default, preview the direct flights list and save', async ({ page }) => {
  let saved = null;
  await page.route('**/*', async (route) => {
    const url = route.request().url();
    if (url.startsWith('file://')) return route.continue();
    if (url.endsWith('/live-travel/bootstrap')) return route.fulfill({ json: bootstrap });
    if (url.endsWith('/live-travel/travel-settings')) {
      if (route.request().method() === 'PUT') { saved = JSON.parse(route.request().postData() || '{}'); return route.fulfill({ json: saved }); }
      return route.fulfill({ json: { lt_show_fares: true, lt_fare_options: 3, lt_fare_style: 'classic', lt_online_booking: true, lt_direct_list: false, lt_date_picker: false, lt_passport_details: false } });
    }
    return route.abort();
  });
  await page.goto(pageUrl);
  await page.getByRole('button', { name: '⚙️ Travel Settings' }).click();
  for (const id of ['#fsDirectList', '#fsDatePicker', '#fsPassport']) await expect(page.locator(id)).toHaveValue('0');
  await page.selectOption('#fsDirectList', '1');
  await expect(page.locator('#fsPreview')).toContainText('Direct flights (2)');
  await expect(page.locator('#fsPreview')).toContainText('• 🛫 Departs: CCJ · 20:00');
  await page.selectOption('#fsShow', '0');
  await expect(page.locator('#fsPreview')).not.toContainText('💳 Fare');
  await page.selectOption('#fsShow', '1');
  await page.selectOption('#fsDatePicker', '1');
  await page.selectOption('#fsPassport', '1');
  await expect(page.locator('#main')).toContainText('Passport Expiry Date');
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.locator('#fsMsg')).toContainText('Saved');
  expect(saved).toMatchObject({ lt_direct_list: true, lt_date_picker: true, lt_passport_details: true });
});

test('fare pick options default on and save when turned off', async ({ page }) => {
  let saved = null;
  await page.route('**/*', async (route) => {
    const url = route.request().url();
    if (url.startsWith('file://')) return route.continue();
    if (url.endsWith('/live-travel/bootstrap')) return route.fulfill({ json: bootstrap });
    if (url.endsWith('/live-travel/travel-settings')) {
      if (route.request().method() === 'PUT') { saved = JSON.parse(route.request().postData() || '{}'); return route.fulfill({ json: saved }); }
      return route.fulfill({ json: { lt_show_fares: true, lt_fare_options: 3, lt_fare_style: 'classic', lt_online_booking: true } });
    }
    return route.abort();
  });
  await page.goto(pageUrl);
  await page.getByRole('button', { name: '⚙️ Travel Settings' }).click();
  await expect(page.locator('#main')).toContainText('Prefer different airlines in options');
  await expect(page.locator('#fsVariety')).toHaveValue('1');
  await expect(page.locator('#fsOnePerFlight')).toHaveValue('1');
  await page.selectOption('#fsVariety', '0');
  await page.selectOption('#fsOnePerFlight', '0');
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.locator('#fsMsg')).toContainText('Saved');
  expect(saved).toMatchObject({ lt_airline_variety: false, lt_one_fare_per_flight: false });
});

test('currency, WhatsApp menu and itineraries are tabs of the same page; the old menu items are gone', async ({ page }) => {
  let itin = null;
  await page.route('**/*', async (route) => {
    const url = route.request().url();
    if (url.startsWith('file://')) return route.continue();
    if (url.endsWith('/live-travel/bootstrap')) return route.fulfill({ json: { ...bootstrap, currency_settings: { default_currency: 'AED', fx_buffer_pct: 1.5, rounding: 'auto', allow_currency_override: 1, auto_detect_phone_currency: 1 }, supported_currencies: [{ code: 'AED', name: 'UAE Dirham' }], fx: { rates: [] } } });
    if (url.endsWith('/live-travel/whatsapp-menu')) return route.fulfill({ json: { menu: { enabled: false, items: [] }, defaults: { items: [] }, travel_flow: false, flights_connected: true, suggested_routes: [], categories: [], portal_counts: {}, portal_sources: [] } });
    if (url.endsWith('/live-travel/travel-settings')) {
      if (route.request().method() === 'PUT') { itin = JSON.parse(route.request().postData() || '{}'); return route.fulfill({ json: { itin_share_pdf: true, itin_auto_images: false } }); }
      return route.fulfill({ json: { itin_share_pdf: false, itin_auto_images: true, lt_show_fares: true, lt_fare_options: 3, lt_fare_style: 'classic', lt_online_booking: true } });
    }
    return route.abort();
  });
  await page.goto(pageUrl);
  await expect(page.locator('#nav')).not.toContainText('💱 Currency');
  await expect(page.locator('#nav')).not.toContainText('💬 WhatsApp Menu');
  await page.getByRole('button', { name: '⚙️ Travel Settings' }).click();
  await page.getByRole('button', { name: '💱 Currency' }).click();
  await expect(page.locator('#cxCur')).toBeVisible();
  await page.getByRole('button', { name: '💬 WhatsApp Menu' }).click();
  await expect(page.getByRole('heading', { name: 'WhatsApp Menu' })).toBeVisible();
  await expect(page.getByRole('button', { name: '✈️ Live fares & booking' })).toBeVisible();
  await page.getByRole('button', { name: '🗺️ Itineraries' }).click();
  await expect(page.locator('#itPdf')).toHaveValue('0');
  await page.selectOption('#itPdf', '1');
  await page.selectOption('#itImg', '0');
  await expect(page.locator('#itCtx')).toHaveValue('1');
  await page.selectOption('#itCtx', '0');
  await page.screenshot({ path: test.info().outputPath('itinerary.png') });
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.locator('#itMsg')).toContainText('Saved');
  expect(itin).toEqual({ itin_share_pdf: true, itin_auto_images: false, lt_contextual_answers: false });
});

test('Chat Style: Resorts V1 for travel agencies — explained, previewed and saved', async ({ page }) => {
  let saved = null;
  await page.route('**/*', async (route) => {
    const url = route.request().url();
    if (url.startsWith('file://')) return route.continue();
    if (url.endsWith('/live-travel/bootstrap')) return route.fulfill({ json: bootstrap });
    if (url.endsWith('/live-travel/travel-settings')) {
      if (route.request().method() === 'PUT') { saved = JSON.parse(route.request().postData() || '{}'); return route.fulfill({ json: { ...saved } }); }
      return route.fulfill({ json: { lt_chat_style: '' } });
    }
    return route.abort();
  });
  await page.goto(pageUrl);
  await page.getByRole('button', { name: '⚙️ Travel Settings' }).click();
  await page.getByRole('button', { name: '🧭 Chat Style' }).click();
  await expect(page.locator('#rv1Opts')).toBeHidden();
  await page.locator('input[name="flyStyle"][value="resorts_v1"]').check();
  await expect(page.locator('#rv1Opts')).toBeVisible();
  await expect(page.locator('#rv1Opts')).toContainText('name, phone, adults, kids, rooms, check-in date and budget');
  await expect(page.locator('#rv1Opts')).toContainText('bot stays silent');
  await expect(page.locator('#flyOpts')).toBeHidden();
  await expect(page.locator('#flyPreviewTitle')).toHaveText('Preview · Resorts V1');
  await expect(page.locator('#flyPreview')).toContainText('Choose your destination');
  await expect(page.locator('#flyPreview')).toContainText('Fill details');
  await expect(page.locator('#flyPreview')).not.toContainText('Book now');
  await page.getByRole('button', { name: /^Save/ }).first().click();
  await expect.poll(() => saved?.lt_chat_style).toBe('resorts_v1');
});

test('Chat Style: Airindia — menu, Travel Details form and portal checkout, saved with the portal link', async ({ page }) => {
  let saved = null;
  await page.route('**/*', async (route) => {
    const url = route.request().url();
    if (url.startsWith('file://')) return route.continue();
    if (url.endsWith('/live-travel/bootstrap')) return route.fulfill({ json: bootstrap });
    if (url.endsWith('/live-travel/travel-settings')) {
      if (route.request().method() === 'PUT') { saved = JSON.parse(route.request().postData() || '{}'); return route.fulfill({ json: { ...saved } }); }
      return route.fulfill({ json: { lt_chat_style: '' } });
    }
    if (url.endsWith('/live-travel/airindia/form')) {
      if (route.request().method() === 'POST') return route.fulfill({ json: { ready: true, flow_id: 'F123', missing: [], last_error: '' } });
      return route.fulfill({ json: { ready: false, flow_id: '', missing: ['Worker secret NATIVE_FORMS_PRIVATE_KEY_PEM'], last_error: 'Registering the encryption key: Invalid key' } });
    }
    return route.abort();
  });
  await page.goto(pageUrl);
  await page.getByRole('button', { name: '⚙️ Travel Settings' }).click();
  await page.getByRole('button', { name: '🧭 Chat Style' }).click();
  await expect(page.locator('#airOpts')).toBeHidden();
  await page.locator('input[name="flyStyle"][value="airindia"]').check();
  await expect(page.locator('#airOpts')).toBeVisible();
  await expect(page.locator('#airFormStatus')).toContainText('Not ready');
  await expect(page.locator('#airFormStatus')).toContainText('NATIVE_FORMS_PRIVATE_KEY_PEM');
  await expect(page.locator('#airFormStatus')).toContainText('Invalid key');
  await page.locator('#airFormSetup').click();
  await expect(page.locator('#airFormStatus')).toContainText('✓ Ready');
  await expect(page.locator('#flyOpts')).toBeHidden();
  await expect(page.locator('#flyPreviewTitle')).toHaveText('Preview · Airindia');
  await expect(page.locator('#flyPreview')).toContainText('Hi 👋 Welcome to');
  await expect(page.locator('#flyPreview')).toContainText('Travel Details');
  await page.locator('#airBot').fill('Maya');
  await page.locator('#airPortal').fill('http://insecure.test');
  await page.getByRole('button', { name: /^Save/ }).first().click();
  await expect(page.locator('#flyMsg')).toContainText('https://');
  await expect(page.locator('#flyPreview')).not.toContainText('Shall I check flights for you?');
  await expect(page.locator('#flyPreview')).toContainText('Which one should I book?');
  await expect(page.locator('#flyPreview')).toContainText('1. AI 6537 · 08:50–11:35 · Non-stop');
  await expect(page.locator('#flyPreview')).toContainText('Which one should I book?');
  await expect(page.locator('#flyPreview')).toContainText('We have 2 Dubai visas');
  await expect(page.locator('#flyPreview')).toContainText('no reply');
  await expect(page.locator('#flyPreview')).toContainText('Our staff will call you shortly');
  await page.locator('#airHandover').fill('Nammude staff ippo vilikkum 📞');
  await expect(page.locator('#flyPreview')).toContainText('Nammude staff ippo vilikkum 📞');
  await expect(page.locator('#airOpts')).toContainText('photos, video and PDF');
  await expect(page.locator('#airOpts')).toContainText('60 seconds');
  await expect(page.locator('#flyPreview')).toContainText('Chat with Saheer');
  await page.locator('#airPortal').fill('https://book.abc.test/flights');
  await expect(page.locator('#flyPreview')).toContainText('opens your booking portal');
  await expect(page.locator('#flyPreview')).toContainText("I'm Maya from");
  await page.getByRole('button', { name: /^Save/ }).first().click();
  await expect.poll(() => saved?.lt_chat_style).toBe('airindia');
  expect(saved.lt_airindia_portal_url).toBe('https://book.abc.test/flights');
  expect(saved.lt_airindia_bot_name).toBe('Maya');
  expect(saved.lt_airindia_handover_text).toBe('Nammude staff ippo vilikkum 📞');
});

test('Chat Style: Airindia ✨ Extras save with the style; 📊 Report shows the funnel and takes answers', async ({ page }) => {
  let saved = null, answered = null, templated = false;
  let unanswered = [{ id: 4, question: 'Do you arrange Canton fair passes?', topic: 'Canton fair', count: 2, at: '2026-12-06T08:00:00Z' }];
  await page.route('**/*', async (route) => {
    const req = route.request(), url = req.url();
    if (url.startsWith('file://')) return route.continue();
    if (url.endsWith('/live-travel/bootstrap')) return route.fulfill({ json: bootstrap });
    if (url.endsWith('/live-travel/travel-settings')) {
      if (req.method() === 'PUT') { saved = JSON.parse(req.postData() || '{}'); return route.fulfill({ json: { ...saved } }); }
      return route.fulfill({ json: { lt_chat_style: 'airindia', lt_airindia_followups: true, lt_airindia_office_start: 9, lt_airindia_office_end: 21 } });
    }
    if (url.endsWith('/live-travel/airindia/form')) return route.fulfill({ json: { ready: true, flow_id: 'F1', missing: [], last_error: '' } });
    if (url.endsWith('/live-travel/airindia/template')) { templated = true; return route.fulfill({ json: { ok: true, name: 'trip_update_v1', language: 'en', status: 'PENDING' } }); }
    if (url.endsWith('/live-travel/airindia/unanswered')) { answered = JSON.parse(req.postData() || '{}'); unanswered = []; return route.fulfill({ json: { ok: true } }); }
    if (url.includes('/live-travel/airindia/report')) return route.fulfill({ json: { days: 7, unanswered, answered: answered ? [{ id: 4, question: 'Do you arrange Canton fair passes?', answer: answered.answer }] : [],
      funnel: [['menu', 'Menu opened', 20, 100], ['form', 'Form sent', 12, 60], ['card', 'Trip details in', 8, 40], ['flights', 'Flights shown', 6, 30], ['chosen', 'Flight chosen', 3, 15], ['checkout', 'Booking link sent', 3, 15], ['booked', 'Booked', 1, 5]].map(([step, label, n, pct]) => ({ step, label, n, pct })) } });
    return route.abort();
  });
  await page.goto(pageUrl);
  await page.getByRole('button', { name: '⚙️ Travel Settings' }).click();
  await page.getByRole('button', { name: '🧭 Chat Style' }).click();
  await expect(page.locator('#airExtras')).toBeVisible();
  for (const k of ['followups', 'visa_offer', 'price_alerts', 'cross_sell', 'hot_alerts', 'office_hours', 'repeat', 'match_language', 'trip_messages'])
    await expect(page.locator(`#airX_${k}`)).toBeChecked();
  await page.locator('#airX_cross_sell').uncheck();
  await page.selectOption('#airXStart', '10');
  await page.selectOption('#airXPax', 'always');
  // Report: the funnel, then an answer for the unanswered question.
  await expect(page.locator('#airRepBody')).toContainText('Menu opened');
  await expect(page.locator('#airRepBody')).toContainText('Booked');
  await expect(page.locator('#airRepBody')).toContainText('Do you arrange Canton fair passes?');
  await expect(page.locator('#airRepBody')).toContainText('×2');
  await page.locator('#airA4').fill('Yes — AED 150 per pass.');
  await page.locator('#airQ4').getByRole('button', { name: 'Save answer' }).click();
  await expect.poll(() => answered).toEqual({ id: 4, answer: 'Yes — AED 150 per pass.' });
  await expect(page.locator('#airRepBody')).toContainText('the bot answered everything');
  await expect(page.locator('#airRepBody')).toContainText('Saved answers (1)');
  // Template for messages after 24 hours.
  await page.locator('#airXTplBtn').click();
  await expect(page.locator('#airXTplMsg')).toContainText('Submitted');
  expect(templated).toBe(true);
  await expect(page.locator('#airXTpl')).toHaveValue('trip_update_v1');
  await page.getByRole('button', { name: /^Save chat style/ }).click();
  await expect.poll(() => saved?.lt_chat_style).toBe('airindia');
  expect(saved.lt_airindia_cross_sell).toBe(false);
  expect(saved.lt_airindia_followups).toBe(true);
  expect(saved.lt_airindia_office_start).toBe(10);
  expect(saved.lt_airindia_office_end).toBe(21);
  expect(saved.lt_airindia_pax_form).toBe('always');
  expect(saved.lt_airindia_template).toBe('trip_update_v1');
});

test('Chat Style: Airindia 🤫 staff quiet hours save; 🤝 Partners: approve a spotted partner, check ledger entries, add one', async ({ page }) => {
  let saved = null;
  const posts = [];
  let partners = [{ phone: '918129652449', name: 'Simi', status: 'suggested', note: 'Bank transfer failed, cash expected Monday for 5 tickets' }];
  let ledger = [{ id: 3, phone: '918129652449', name: 'Simi', item: '5 tickets', tickets: 5, amount: 14031, currency: 'INR', status: 'expected', due: '2026-12-07', source: 'Ready payment aanu', review: 'review' }];
  await page.route('**/*', async (route) => {
    const req = route.request(), url = req.url();
    if (url.startsWith('file://')) return route.continue();
    if (url.endsWith('/live-travel/bootstrap')) return route.fulfill({ json: bootstrap });
    if (url.endsWith('/live-travel/travel-settings')) {
      if (req.method() === 'PUT') { saved = JSON.parse(req.postData() || '{}'); return route.fulfill({ json: { ...saved } }); }
      return route.fulfill({ json: { lt_chat_style: 'airindia', lt_airindia_staff_quiet_hours: 2 } });
    }
    if (url.endsWith('/live-travel/airindia/form')) return route.fulfill({ json: { ready: true, flow_id: 'F1', missing: [], last_error: '' } });
    if (url.includes('/live-travel/airindia/report')) return route.fulfill({ json: { days: 7, unanswered: [], answered: [], funnel: [] } });
    if (url.endsWith('/live-travel/airindia/partners')) {
      if (req.method() === 'POST') {
        const b = JSON.parse(req.postData() || '{}'); posts.push(['partners', b]);
        const p = partners.find(x => x.phone === b.phone.replace(/\D/g, ''));
        if (p) p.status = b.status; else partners.push({ phone: b.phone.replace(/\D/g, ''), name: b.name, status: b.status, note: '' });
        return route.fulfill({ json: { ok: true } });
      }
      return route.fulfill({ json: { partners, ledger } });
    }
    if (url.endsWith('/live-travel/airindia/ledger')) {
      const b = JSON.parse(req.postData() || '{}'); posts.push(['ledger', b]);
      const e = ledger.find(x => x.id === b.id);
      if (b.review === 'ok') e.review = 'ok';
      if (b.status) { e.status = b.status; e.review = 'ok'; }
      return route.fulfill({ json: { ok: true } });
    }
    return route.abort();
  });
  await page.goto(pageUrl);
  await page.getByRole('button', { name: '⚙️ Travel Settings' }).click();
  await page.getByRole('button', { name: '🧭 Chat Style' }).click();
  await expect(page.locator('#airX_staff_quiet')).toBeChecked();
  await expect(page.locator('#airX_partners')).toBeChecked();
  await expect(page.locator('#airX_see_more')).toBeChecked();
  await page.locator('#airX_see_more').uncheck();
  await page.selectOption('#airXQuiet', '4');
  // Partners: the spotted one, with its ledger entry to check.
  const pt = page.locator('#airPtBody');
  await expect(pt).toContainText('Simi');
  await expect(pt).toContainText('Spotted — check');
  await expect(pt).toContainText('5 tickets · INR 14,031 · 📅 Expected Mon 7 Dec');
  await expect(pt).toContainText('To check');
  await page.locator('#airPt918129652449').getByRole('button', { name: '✓ Partner' }).click();
  await expect(page.locator('#airPt918129652449')).toContainText('Partner');
  await page.locator('#airLg3').getByRole('button', { name: '✓ Correct' }).click();
  await expect(page.locator('#airLg3')).not.toContainText('To check');
  await expect(pt).toContainText('still to come: Simi INR 14,031');
  await page.locator('#airLg3').getByRole('button', { name: 'Mark paid' }).click();
  await expect(page.locator('#airLg3')).toContainText('✅ Paid');
  await page.locator('#airPtPhone').fill('+971 50 111 2222');
  await page.locator('#airPtName').fill('Gulf Tours');
  await page.getByRole('button', { name: 'Add partner' }).click();
  await expect(pt).toContainText('Gulf Tours');
  expect(posts).toEqual([
    ['partners', { phone: '918129652449', status: 'partner' }],
    ['ledger', { id: 3, review: 'ok' }],
    ['ledger', { id: 3, status: 'paid' }],
    ['partners', { phone: '+971 50 111 2222', name: 'Gulf Tours', status: 'partner' }],
  ]);
  await page.getByRole('button', { name: /^Save chat style/ }).click();
  await expect.poll(() => saved?.lt_airindia_staff_quiet_hours).toBe(4);
  expect(saved.lt_airindia_partners).toBe(true);
  expect(saved.lt_airindia_staff_quiet).toBe(true);
  expect(saved.lt_airindia_see_more).toBe(false);
});

// The built-in KMC style as /live-travel/mountaineers-defaults gives it (trimmed).
const MTN_DEFAULTS = {
  rules: 'KMC RULES (both packages):\n- Never invent fares.',
  packages: [
    { id: 'kmc_kashmir', name: 'Kashmir Group Tour 2027', destination: 'Kashmir', nights: 10, sharing: ['Double', 'Triple', 'Quad'], boarding: true,
      fares: { kerala: { Double: 26499, Triple: 25499, Quad: 25499 }, delhi: { Double: 22099, Triple: 21099, Quad: 21099 } }, advance: 2000, kb: 'PACKAGE: Kashmir Group Tour 2027' },
    { id: 'kmc_kad', name: 'Kashmir – Agra – Delhi Group Tour 2027', destination: 'Kashmir – Agra – Delhi', nights: 11, sharing: ['Double', 'Triple'], boarding: true,
      fares: { kerala: { Double: 29999, Triple: 29999 } }, advance: 0, kb: 'PACKAGE: Kashmir – Agra – Delhi' },
  ],
  upgrades: { delhi: 2600, full: 3400 },
  handover: { opening: 'ശരി! നിങ്ങളുടെ എല്ലാ വിവരങ്ങളും ഞങ്ങൾ രേഖപ്പെടുത്തിയിട്ടുണ്ട്.', package: '🌴', departure: '📍 Departure', date: '📅 Travel Date', adults: '👥 Adults',
    children: '🧒 Children', ages: 'വയസ്സ്', room: '🛏️ Room Preference', sharing: 'Sharing', flight: '✈️ One-way Flight', upgrade: '🚆 Train Upgrade',
    upgrade_note: 'അധികം / ഒരാൾക്ക് (ലഭ്യത KMC ഉറപ്പാക്കും)', rate: '💰 Package Rate', per_person: '/ ഒരാൾക്ക്', rate_flight: 'ഫൈനൽ തുക അറിയിക്കും',
    advance: '💳 Booking Advance', itinerary: '📋 യാത്രയുടെ വിശദമായ Full Itinerary താഴെ നൽകുന്നു.',
    closing: 'ഇനിയുള്ള കാര്യങ്ങൾക്കായി {team} ടീം നിങ്ങളെ ബന്ധപ്പെടും.\n\nനിങ്ങളുടെ താൽപര്യത്തിന് നന്ദി!', signoff: 'Team {team}' },
};

test('Chat Style: Mountaineers — Malayalam, one message per reply, prompt greeting, client itineraries in Malayalam at the end; previewed and saved', async ({ page }) => {
  let saved = null;
  await page.route('**/*', async (route) => {
    const url = route.request().url();
    if (url.startsWith('file://')) return route.continue();
    if (url.endsWith('/live-travel/bootstrap')) return route.fulfill({ json: bootstrap });
    if (url.endsWith('/live-travel/travel-settings')) {
      if (route.request().method() === 'PUT') { saved = JSON.parse(route.request().postData() || '{}'); return route.fulfill({ json: { ...saved } }); }
      return route.fulfill({ json: { lt_chat_style: '' } });
    }
    if (url.endsWith('/live-travel/mountaineers-defaults')) return route.fulfill({ json: MTN_DEFAULTS });
    return route.abort();
  });
  await page.goto(pageUrl);
  await page.getByRole('button', { name: '⚙️ Travel Settings' }).click();
  await page.getByRole('button', { name: '🧭 Chat Style' }).click();
  await expect(page.locator('#mtnOpts')).toBeHidden();
  await page.locator('input[name="flyStyle"][value="mountaineers"]').check();
  await expect(page.locator('#mtnOpts')).toBeVisible();
  await expect(page.locator('#mtnOpts')).toContainText('one WhatsApp message');
  await expect(page.locator('#mtnOpts')).toContainText('the greeting written in your bot prompt');
  await expect(page.locator('#flyOpts')).toBeHidden();
  await expect(page.locator('#flyPreviewTitle')).toHaveText('Preview · Mountaineers');
  await expect(page.locator('#flyPreview')).toContainText('ഏത് പാക്കേജിനെക്കുറിച്ചാണ് അറിയേണ്ടത്?');
  await expect(page.locator('#mtnKb')).toBeChecked();
  await expect(page.locator('#mtnOpts')).toContainText('Kashmir – Agra – Delhi Group Tour 2027');
  await expect(page.locator('#flyPreview')).toContainText('💰 Package Rate: ₹25,499 / ഒരാൾക്ക്');
  await expect(page.locator('#flyPreview')).toContainText('📋 യാത്രയുടെ വിശദമായ Full Itinerary താഴെ നൽകുന്നു.');
  await expect(page.locator('#mtnOpts')).toContainText('During the chat nothing is sent unasked');
  // 📄 Itineraries: the client's own, sent in Malayalam — a box per KMC package, more rows for other packages.
  await expect(page.locator('#mtnOpts')).toContainText('always in Malayalam');
  await expect(page.locator('#mtnItins .mtnItinText')).toHaveCount(2);
  // Each box has a title, the package name to start with, that can be changed (or emptied).
  await expect(page.locator('#mtnItins .mtnItinTitle').first()).toHaveValue('Kashmir Group Tour 2027');
  await page.locator('#mtnItins .mtnItinTitle').first().fill('കാശ്മീർ ഗ്രൂപ്പ് ടൂർ 2027 🏔️');
  await page.locator('#mtnItins .mtnItinText').first().fill('ദിവസം 1 – കൊച്ചിയിൽ നിന്ന് ഡൽഹി');
  await page.locator('#mtnItinAdd').click();
  await page.locator('#mtnItins .mtnItinName').fill('Ladakh Bike Trip');
  await page.locator('#mtnItins .mtnItinText').nth(2).fill('Day 1 – Leh arrival');
  await page.locator('#mtnItinAdd').click();
  await expect(page.locator('#mtnItins .mtnItinText')).toHaveCount(4);
  await expect(page.locator('#flyPreview .wmbtn')).toHaveCount(0);
  await page.locator('#mtnOpts input[placeholder="Leave empty to use your business name"]').fill('Kerala Mountaineering Club');
  await expect(page.locator('#flyPreview')).toContainText('Kerala Mountaineering Club-ലേക്ക് സ്വാഗതം');
  await expect(page.locator('#flyPreview')).toContainText('Team KMC');
  await page.getByRole('button', { name: /^Save/ }).first().click();
  await expect.poll(() => saved?.lt_chat_style).toBe('mountaineers');
  expect(saved.lt_flyindo_agency_name).toBe('Kerala Mountaineering Club');
  expect(saved.lt_mtn_builtin_kb).toBe(true);
  // Nothing edited in ✏️: the built-in KMC style stays (only differences are saved).
  expect(saved.lt_mtn_kmc).toEqual({ rules: '', packages: null, upgrades: null, handover: {} });
  // Empty boxes are not saved.
  expect(saved.lt_mtn_itineraries).toEqual([
    { key: 'kmc_kashmir', name: 'Kashmir Group Tour 2027', title: 'കാശ്മീർ ഗ്രൂപ്പ് ടൂർ 2027 🏔️', text: 'ദിവസം 1 – കൊച്ചിയിൽ നിന്ന് ഡൽഹി' },
    { key: '', name: 'Ladakh Bike Trip', title: 'Ladakh Bike Trip', text: 'Day 1 – Leh arrival' },
  ]);
  await page.locator('#flyPreview').screenshot({ path: process.env.MTN_SHOT || 'test-results/mountaineers-preview.png' });
});

test('Chat Style: Mountaineers ✏️ — edit KMC rules, packages (fares, advance) and the final message; only the changes are saved', async ({ page }) => {
  let saved = null;
  await page.route('**/*', async (route) => {
    const url = route.request().url();
    if (url.startsWith('file://')) return route.continue();
    if (url.endsWith('/live-travel/bootstrap')) return route.fulfill({ json: bootstrap });
    if (url.endsWith('/live-travel/travel-settings')) {
      if (route.request().method() === 'PUT') { saved = JSON.parse(route.request().postData() || '{}'); return route.fulfill({ json: { ...saved } }); }
      return route.fulfill({ json: { lt_chat_style: 'mountaineers', lt_flyindo_agency_name: 'Kerala Mountaineering Club', lt_mtn_kmc: { rules: '', packages: null, upgrades: { delhi: 2800 }, handover: {} } } });
    }
    if (url.endsWith('/live-travel/mountaineers-defaults')) return route.fulfill({ json: MTN_DEFAULTS });
    return route.abort();
  });
  await page.goto(pageUrl);
  await page.getByRole('button', { name: '⚙️ Travel Settings' }).click();
  await page.getByRole('button', { name: '🧭 Chat Style' }).click();
  await page.locator('#mtnEdit summary').click();
  // Filled with what the bot uses now: the built-in parts, plus the saved upgrade fare.
  await expect(page.locator('#mtnKRules')).toHaveValue(MTN_DEFAULTS.rules);
  await expect(page.locator('#mtnKPkgs .mtnKPkg')).toHaveCount(2);
  await expect(page.locator('#mtnKPkgs .mtnKName').first()).toHaveValue('Kashmir Group Tour 2027');
  await expect(page.locator('#mtnEditBody')).toContainText('Kerala ↔ Kerala');
  await expect(page.locator('#mtnEditBody input[onchange="mtnKUp(\'delhi\',this.value)"]')).toHaveValue('2800');

  // Rules, a fare, the advance, the sign-off.
  await page.locator('#mtnKRules').fill('KMC RULES (edited)');
  const fare = page.locator('#mtnKPkgs .mtnKPkg').first().locator('.mtnKFares tr').nth(1).locator('input').nth(1); // Kerala, Triple
  await fare.fill('25999'); await fare.dispatchEvent('change');
  const adv = page.locator('#mtnKPkgs .mtnKPkg').first().locator('input[placeholder="none"]');
  await adv.fill('2500'); await adv.dispatchEvent('change');
  await page.locator('#mtnEditBody .mtnKHo[data-k="signoff"]').fill('Team {team} 🏔️');
  await expect(page.locator('#flyPreview')).toContainText('💰 Package Rate: ₹25,999 / ഒരാൾക്ക്');
  await expect(page.locator('#flyPreview')).toContainText('💳 Booking Advance: ₹2,500');
  await expect(page.locator('#flyPreview')).toContainText('Team KMC 🏔️');

  // A new package: its own fares by its sharing options, and an itinerary box.
  await page.locator('#mtnKAdd').click();
  await expect(page.locator('#mtnKPkgs .mtnKPkg')).toHaveCount(3);
  const np = page.locator('#mtnKPkgs .mtnKPkg').nth(2);
  await np.locator('.mtnKName').fill('Ladakh Bike Expedition'); await np.locator('.mtnKName').dispatchEvent('change');
  await np.locator('.mtnKSharing').fill('double, single'); await np.locator('.mtnKSharing').dispatchEvent('change');
  await expect(page.locator('#mtnKPkgs .mtnKPkg').nth(2).locator('.mtnKFares th')).toHaveText(['', 'Double', 'Single']);
  const nf = page.locator('#mtnKPkgs .mtnKPkg').nth(2).locator('.mtnKFares tr').nth(1).locator('input').first();
  await nf.fill('45000'); await nf.dispatchEvent('change');
  await page.locator('#mtnKPkgs .mtnKPkg').nth(2).locator('.mtnKKb').fill('Leh, Khardung La');
  await expect(page.locator('#mtnItins .mtnItinText')).toHaveCount(3);
  await expect(page.locator('#mtnItins')).toContainText('Ladakh Bike Expedition');

  // Remove the second package (confirm).
  page.once('dialog', d => d.accept());
  await page.locator('#mtnKPkgs .mtnKPkg').nth(1).getByRole('button', { name: /Remove package/ }).click();
  await expect(page.locator('#mtnKPkgs .mtnKPkg')).toHaveCount(2);
  await expect(page.locator('#mtnItins .mtnItinText')).toHaveCount(2);

  await page.getByRole('button', { name: /^Save/ }).first().click();
  await expect.poll(() => saved?.lt_mtn_kmc).toBeTruthy();
  const k = saved.lt_mtn_kmc;
  expect(k.rules).toBe('KMC RULES (edited)');
  expect(k.packages.map(p => p.name)).toEqual(['Kashmir Group Tour 2027', 'Ladakh Bike Expedition']);
  expect(k.packages[0].fares.kerala.Triple).toBe(25999);
  expect(k.packages[0].advance).toBe(2500);
  expect(k.packages[1]).toMatchObject({ sharing: ['Double', 'Single'], fares: { kerala: { Double: 45000 } }, kb: 'Leh, Khardung La' });
  expect(k.upgrades).toEqual({ delhi: 2800, full: 3400 });
  expect(k.handover).toEqual({ signoff: 'Team {team} 🏔️' }, 'only the changed wording');
  await page.locator('#mtnOpts').screenshot({ path: process.env.MTN_EDIT_SHOT || 'test-results/mtn-edit.png' });
});

test('Chat Style: Mountaineers 📄 — an itinerary saved without a title shows its package name as an editable title; editing it turns it on', async ({ page }) => {
  let saved = null;
  await page.route('**/*', async (route) => {
    const url = route.request().url();
    if (url.startsWith('file://')) return route.continue();
    if (url.endsWith('/live-travel/bootstrap')) return route.fulfill({ json: bootstrap });
    if (url.endsWith('/live-travel/travel-settings')) {
      if (route.request().method() === 'PUT') { saved = JSON.parse(route.request().postData() || '{}'); return route.fulfill({ json: { ...saved } }); }
      return route.fulfill({ json: { lt_chat_style: 'mountaineers', lt_mtn_itineraries: [
        { key: 'kmc_kashmir', name: 'Kashmir Group Tour 2027', title: '', text: 'കേരളം → ഡൽഹി → കത്ര' },
        { key: 'kmc_kad', name: 'Kashmir – Agra – Delhi Group Tour 2027', title: '', text: '❄️ കാശ്മീർ – ആഗ്ര – ഡൽഹി ഗ്രൂപ്പ് ടൂർ 2027 ❄️' }] } });
    }
    if (url.endsWith('/live-travel/mountaineers-defaults')) return route.fulfill({ json: MTN_DEFAULTS });
    return route.abort();
  });
  await page.goto(pageUrl);
  await page.getByRole('button', { name: '⚙️ Travel Settings' }).click();
  await page.getByRole('button', { name: '🧭 Chat Style' }).click();
  const titles = page.locator('#mtnItins .mtnItinTitle'), shows = page.locator('#mtnItins .mtnItinShow');
  await expect(titles.nth(0)).toHaveValue('Kashmir Group Tour 2027');
  await expect(titles.nth(1)).toHaveValue('Kashmir – Agra – Delhi Group Tour 2027');
  await expect(shows.nth(0)).not.toBeChecked();
  await expect(shows.nth(1)).not.toBeChecked();
  await titles.first().fill('🏔️ കാശ്മീർ ഗ്രൂപ്പ് ടൂർ 2027');
  await expect(shows.nth(0)).toBeChecked();
  await page.getByRole('button', { name: /^Save/ }).first().click();
  await expect.poll(() => saved?.lt_mtn_itineraries).toBeTruthy();
  expect(saved.lt_mtn_itineraries.map(r => [r.key, r.title])).toEqual([['kmc_kashmir', '🏔️ കാശ്മീർ ഗ്രൂപ്പ് ടൂർ 2027'], ['kmc_kad', '']]);
  await page.locator('#mtnItins').screenshot({ path: process.env.MTN_TITLE_SHOT || 'test-results/mtn-titles.png' });
});

test('Chat Style: B2B Leads — Google Sheet link: share instructions, Test writes headers, saved with the flow', async ({ page }) => {
  let saved = null, tested = null;
  const SHEET = 'https://docs.google.com/spreadsheets/d/18F2lk287frMCOF9XuK6lI-iBoN-Sv9wXLNniUZ8Rde8/edit#gid=0';
  await page.route('**/*', async (route) => {
    const url = route.request().url();
    if (url.startsWith('file://')) return route.continue();
    if (url.endsWith('/live-travel/bootstrap')) return route.fulfill({ json: bootstrap });
    if (url.endsWith('/live-travel/travel-settings')) {
      if (route.request().method() === 'PUT') { saved = JSON.parse(route.request().postData() || '{}'); return route.fulfill({ json: { ...saved } }); }
      return route.fulfill({ json: { lt_chat_style: 'b2b_leads', lt_b2b: {} } });
    }
    if (url.endsWith('/live-travel/b2b-sheet')) {
      if (route.request().method() === 'POST') { tested = JSON.parse(route.request().postData() || '{}'); return route.fulfill({ json: { ok: true, tab: 'Leads' } }); }
      return route.fulfill({ json: { service_account_email: 'sync@leadvyne.iam.gserviceaccount.com', configured: true, last: null } });
    }
    return route.abort();
  });
  await page.goto(pageUrl);
  await page.getByRole('button', { name: '⚙️ Travel Settings' }).click();
  await page.getByRole('button', { name: '🧭 Chat Style' }).click();
  const box = page.locator('#b2bSheetBox');
  await expect(box).toContainText('sync@leadvyne.iam.gserviceaccount.com');
  await expect(box).toContainText('WhatsApp Number');
  await box.getByRole('button', { name: /Test/ }).click();
  await expect(page.locator('#b2bSheetMsg')).toContainText('Paste the Google Sheet link first');
  await page.locator('#b2bSheetUrl').fill('https://example.com/not-a-sheet');
  await page.getByRole('button', { name: /^Save/ }).first().click();
  await expect(page.locator('#flyMsg')).toContainText('Google Sheet link');
  expect(saved).toBeNull();
  await page.locator('#b2bSheetUrl').fill(SHEET);
  await box.getByRole('button', { name: /Test/ }).click();
  await expect(page.locator('#b2bSheetMsg')).toContainText('Connected — headers written on “Leads”');
  expect(tested.sheet_url).toBe(SHEET);
  expect(tested.lt_b2b.questions).toHaveLength(7);
  await page.getByRole('button', { name: /^Save/ }).first().click();
  await expect.poll(() => saved?.lt_b2b?.sheet_url).toBe(SHEET);
  await box.screenshot({ path: process.env.B2B_SHEET_SHOT || 'test-results/b2b-sheet.png' });
});

test('Chat Style: B2B Leads — default questions shown, edited (text, options, priority), previewed and saved', async ({ page }) => {
  let saved = null;
  await page.route('**/*', async (route) => {
    const url = route.request().url();
    if (url.startsWith('file://')) return route.continue();
    if (url.endsWith('/live-travel/bootstrap')) return route.fulfill({ json: bootstrap });
    if (url.endsWith('/live-travel/travel-settings')) {
      if (route.request().method() === 'PUT') { saved = JSON.parse(route.request().postData() || '{}'); return route.fulfill({ json: { ...saved } }); }
      return route.fulfill({ json: { lt_chat_style: '', lt_b2b: {} } });
    }
    // Defaults endpoint unavailable (older worker): the page's built-in copy is used.
    return route.abort();
  });
  await page.goto(pageUrl);
  await page.getByRole('button', { name: '⚙️ Travel Settings' }).click();
  await page.getByRole('button', { name: '🧭 Chat Style' }).click();
  await expect(page.locator('#b2bOpts')).toBeHidden();
  await page.locator('input[name="flyStyle"][value="b2b_leads"]').check();
  await expect(page.locator('#b2bOpts')).toBeVisible();
  await expect(page.locator('#flyOpts')).toBeHidden();
  await expect(page.locator('#mtnOpts')).toBeHidden();
  await expect(page.locator('#airOpts')).toBeHidden();
  await expect(page.locator('#flyPreviewTitle')).toHaveText('Preview · B2B Leads');
  // The seven handover-plan questions, Q7's options tagged for follow-up priority.
  const q = page.locator('#b2bEditBody .wmitem');
  await expect(q).toHaveCount(7);
  await expect(q.nth(0).locator('input.wmtitle').first()).toHaveValue('What type of travel leads are you looking for?');
  await expect(q.nth(6).locator('select').first()).toHaveValue('high');
  await expect(page.locator('#flyPreview')).toContainText('May we know your full name?');
  await expect(page.locator('#flyPreview')).toContainText('1/7. What type of travel leads are you looking for?');

  await page.locator('#b2bOpts input[placeholder="Leave empty to use your business name"]').fill('Tripeeto International');
  await expect(page.locator('#flyPreview')).toContainText("Welcome to Tripeeto International's B2B Travel Partnership Program");
  // Edit: a new question with three options, one tagged High; Q3 removed.
  await page.locator('#b2bEditBody').getByRole('button', { name: '＋ Add question' }).click();
  await expect(q).toHaveCount(8);
  await q.nth(7).locator('input.wmtitle').first().fill('Do you have an IATA licence?');
  await q.nth(7).locator('input[placeholder="Option"]').nth(0).fill('Yes');
  await q.nth(7).locator('input[placeholder="Option"]').nth(1).fill('No');
  await q.nth(7).getByRole('button', { name: '＋ Option' }).click();
  await q.nth(7).locator('input[placeholder="Option"]').nth(2).fill('Applying');
  await q.nth(7).locator('select').nth(0).selectOption('high');
  page.once('dialog', d => d.accept());
  await q.nth(2).getByRole('button', { name: '✕' }).first().click();
  await expect(q).toHaveCount(7);
  await expect(page.locator('#flyPreview')).toContainText('7/7. Do you have an IATA licence?');
  await page.locator('#b2bOpts summary', { hasText: '✏️ Messages' }).click();
  await page.locator('#b2bOpts textarea').last().fill('Thanks {agency}! We will call you.');
  await expect(page.locator('#flyPreview')).toContainText('Thanks Tripeeto International! We will call you.');

  await page.getByRole('button', { name: /^Save/ }).first().click();
  await expect.poll(() => saved?.lt_chat_style).toBe('b2b_leads');
  expect(saved.lt_flyindo_agency_name).toBe('Tripeeto International');
  expect(saved.lt_b2b.ai).toBe(true);
  expect(saved.lt_b2b.done).toBe('Thanks {agency}! We will call you.');
  expect(saved.lt_b2b.questions).toHaveLength(7);
  expect(saved.lt_b2b.questions.map(x => x.q)).not.toContain('How many travel leads do you need per month?');
  expect(saved.lt_b2b.questions[6]).toEqual({ q: 'Do you have an IATA licence?', options: [{ text: 'Yes', priority: 'high' }, { text: 'No', priority: '' }, { text: 'Applying', priority: '' }] });
  await expect(page.locator('#flyMsg')).toContainText('B2B Leads');
  await page.locator('#flyPreview').screenshot({ path: process.env.B2B_SHOT || 'test-results/b2b-preview.png' });

  // A question left with one option is not saved.
  await q.nth(0).locator('input[placeholder="Option"]').nth(1).fill('');
  saved = null;
  await page.getByRole('button', { name: /^Save/ }).first().click();
  await expect(page.locator('#flyMsg')).toHaveText('Question 1 needs at least 2 options.');
  expect(saved).toBeNull();
});
