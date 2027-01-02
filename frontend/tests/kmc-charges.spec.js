// 🏔️ KMC: additional charges on the quotation and the itinerary, and the client's own terms and cancellation
// policy on both PDFs. The real Worker module answers /kmc on in-memory SQLite.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sqliteD1 } from '../../cloudflare-worker/umrah-test-env.js';
import { handleKmc } from '../../cloudflare-worker/kmc-trips.js';
test.use({ serviceWorkers: 'block' });
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), ME = 'owner@kmc.example';
const TERMS = Array.from({ length: 110 }, (_, i) => `${i + 1}. TERM-${i + 1}- Guests follow the trip leader and carry a valid photo ID (₹${i}).`).join('\n');
const POLICY = 'Before 30 days: 10% is kept.\nWithin 7 days: no refund. END-OF-POLICY';
const ITIN = { Id: 7, title: 'Rajasthan 6D', client_name: 'Asha', destination: 'Udaipur', nights: 5, currency: 'INR', adult_price: 10000, adults: 2, days: [{ day_no: 1, title: 'UDAIPUR', items: [] }], created_at: '2026-12-26' };

async function open(page, { kmc = true, width = 1280 } = {}) {
  await page.setViewportSize({ width, height: 900 });
  const env = { DB: sqliteD1() }, saves = [], sends = [], errors = []; let down = false; page.on('pageerror', e => errors.push(e.message));
  const c = { Id: 9, client_name: 'KMC', custom_dashboard: 'kmc', authentik_email: ME };
  await page.route('**/*', async route => {
    const req = route.request(), u = new URL(req.url()), m = req.method();
    if (u.host === 'app.test') return route.fulfill({ path: path.join(ROOT, u.pathname) }).catch(() => route.abort());
    if (u.pathname === '/kmc/traveller') return route.fulfill({ json: { traveller_no: 'KMC-T-00001' } });
    if (u.pathname.startsWith('/kmc/')) {
      if (down) return route.fulfill({ status: 500, json: {} });
      const r = await handleKmc(new Request(u.href, { method: m, body: m === 'GET' ? undefined : req.postDataBuffer() }), env, { requireSession: async () => ({ cid: '9', email: ME }), getClient: async () => c, json: (d, s = 200) => new Response(JSON.stringify(d), { status: s }) });
      return route.fulfill({ status: r.status, body: Buffer.from(await r.arrayBuffer()) });
    }
    if (u.pathname === '/quote/send') { sends.push(req.postData() || ''); return route.fulfill({ json: { ok: true } }); }
    if (u.pathname.includes('/meta/tables/')) return route.fulfill({ json: { columns: [] } });
    if (u.pathname.includes('/api/v2/')) { if (m !== 'GET') saves.push(req.postDataJSON()); return route.fulfill({ json: m === 'GET' && /records\/7$/.test(u.pathname) ? Object.assign({}, ...saves.filter(x => x.days)) : { Id: 7, list: [] } }); }
    return route.abort();
  });
  await handleKmc(new Request('https://w.test/kmc/settings', { method: 'POST', body: JSON.stringify({ settings: { terms: TERMS, cancellation_policy: POLICY } }) }), env, { requireSession: async () => ({ cid: '9', email: ME }), getClient: async () => c, json: d => new Response(JSON.stringify(d)) });
  await page.goto('https://app.test/travel-agency.html?client=9&token=t');
  await page.waitForFunction(() => typeof renderItinList === 'function' && window.KmcDocs);
  await page.evaluate(({ it, kmc }) => {
    clientRecord = { Id: 9, client_name: 'KMC', ta_table_ids: JSON.stringify({ itineraries: 'ti' }), ...(kmc ? { custom_dashboard: 'kmc' } : {}) };
    _taTravelSettings = { itin_share_pdf: false, itin_auto_images: false }; _taItineraries = [it]; _taFresh = true;
    allLeads = [{ Id: 1, Name: 'Asha', Phone: '919847000001', ConversationID: '5' }, { Id: 2, Name: 'Biju', Phone: '919847000002', ConversationID: '6' }];
    // The PDF's own text, page by page, read back with pdf.js.
    openPdfPreview = async doc => { window.__pdf = null; if (!window.pdfjsLib) await new Promise(ok => { const s = document.createElement('script'); s.src = 'vendor/pdfjs/pdf.min.js'; s.onload = ok; document.head.append(s); });
      pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdfjs/pdf.worker.min.js'; window.__raw = doc.output('datauristring'); const d = await pdfjsLib.getDocument({ data: new Uint8Array(doc.output('arraybuffer')) }).promise, out = [];
      for (let n = 1; n <= d.numPages; n++) out.push((await (await d.getPage(n)).getTextContent()).items.map(x => x.str).filter(x => x.trim()).join('|')); window.__pdf = out; };
  }, { it: ITIN, kmc });
  return { saves, sends, errors, down: v => { down = v; }, pdf: async () => { await page.waitForFunction(() => window.__pdf); return page.evaluate(() => { const p = window.__pdf; window.__pdf = null; return p; }); } };
}
const add = async (box, name, type, amount) => { await box.locator('.kc-a').click(); const r = box.locator('.kc-r').last(); await r.locator('.kc-n').fill(name); await r.locator('.kc-k').selectOption(type); await r.locator('.kc-m').fill(String(amount)); };
const sample = async box => { await add(box, 'First-class train upgrade', 'add', 2000); await add(box, 'Pichola boat ride', 'add', 500); await add(box, 'One-way flight only', 'deduct', 3000); };
const TABLE = /Package price\|INR 20,000\|First-class train upgrade\|\+ INR 2,000\|Pichola boat ride\|\+ INR 500\|One-way flight only\|- INR 3,000\|Final total\|INR 19,500/;
const whole = p => { const all = p.join('|'); for (let i = 1; i <= 110; i++) expect(all).toContain(`TERM-${i}-`); expect(all).toContain('Terms & Conditions'); expect(all).toMatch(/Cancellation Policy\|Before 30 days/); expect(all).toContain('END-OF-POLICY'); expect(all).toContain('(Rs. 5)'); expect(p.length).toBeGreaterThan(2); };

test('itinerary: charges change the total, are saved, edited and deleted, and print with the policies', async ({ page }) => {
  const s = await open(page);
  await page.evaluate(() => openItinModal(7));
  const box = page.locator('#itinCharges'); await sample(box);
  await expect(box.locator('.kc-s')).toHaveText('Package price INR 20,000 → Final total INR 19,500');
  await page.locator('#itinPreviewBtn').click(); let p = await s.pdf(); expect(p.join('|')).toMatch(TABLE); whole(p);
  await box.locator('.kc-n').first().fill(''); await page.locator('#saveItinBtn').click(); await expect(page.locator('#saveItinMsg')).toHaveText(/what each additional charge/); await expect(page.locator('#saveItinBtn')).toBeEnabled();
  await box.locator('.kc-n').first().fill('First-class train upgrade'); await page.locator('#saveItinBtn').click(); await expect(page.locator('#saveItinMsg')).toHaveText('✓ Saved');
  const saved = s.saves.filter(x => x.days).pop(); expect(JSON.parse(saved.charges)).toHaveLength(3); expect(saved.adult_price).toBe(10000);
  await page.waitForTimeout(900);
  // Opened again: the saved charges are there. Edit one, delete another.
  await page.evaluate(({ it, charges }) => { _taItineraries = [{ ...it, charges }]; openItinModal(7); }, { it: ITIN, charges: saved.charges });
  await expect(box.locator('.kc-r')).toHaveCount(3); await box.locator('.kc-m').first().fill('2500'); await box.locator('.kc-x').nth(2).click();
  await expect(box.locator('.kc-s')).toContainText('Final total INR 23,000');
  await page.locator('#itinPreviewBtn').click(); p = await s.pdf(); expect(p.join('|')).toContain('Final total|INR 23,000'); expect(p.join('|')).not.toContain('One-way flight');
  for (let i = 0; i < 2; i++) await box.locator('.kc-x').first().click();
  await page.locator('#itinPreviewBtn').click(); p = await s.pdf(); expect(p.join('|')).not.toMatch(/Package price\||Final total/); expect(p.join('|')).toContain('Total|INR 20,000');
  // A copy for someone else starts clean; and with the policies unreachable no PDF is made without them.
  await page.evaluate(() => duplicateItin(7)); await expect(box.locator('.kc-r')).toHaveCount(0);
  s.down(true); await page.locator('#itinPreviewBtn').click(); await expect(page.locator('#saveItinMsg')).toContainText("couldn't be loaded");
  expect(s.errors).toEqual([]);
});
test('Send Quotation: an itinerary brings its charges, so both PDFs come to the same total', async ({ page }) => {
  const s = await open(page), charges = JSON.stringify([{ name: 'First-class train upgrade', amount: 2000, type: 'add' }, { name: 'Pichola boat ride', amount: 500, type: 'add' }, { name: 'One-way flight only', amount: 3000, type: 'deduct' }]);
  await page.evaluate(({ it, charges }) => {
    _taPackages = [{ Id: 3, name: 'Kashmir', sell_price: 15000, currency: 'INR' }]; _taItineraries = [{ ...it, charges }]; _taReady = true;
    document.body.innerHTML = '<div id="t" style="padding:16px">' + renderItinSendQuote() + '</div>'; sqMountCharges(); sqFilterLeads();
  }, { it: ITIN, charges });
  const box = page.locator('#sqCharges'); await expect(box.locator('.kc-r')).toHaveCount(0);
  await page.locator('#sqSource').selectOption('itin-7'); await expect(box.locator('.kc-r')).toHaveCount(3); await expect(box.locator('.kc-s')).toContainText('INR 19,500');
  await page.getByRole('button', { name: 'Preview PDF' }).click(); let p = await s.pdf(); expect(p.join('|')).toMatch(TABLE); expect(p.join('|')).not.toContain('Grand Total'); whole(p);
  await page.locator('#sqPax').fill('3'); await expect(box.locator('.kc-s')).toContainText('Final total INR 29,500'); await page.locator('#sqPax').fill('2');
  await page.locator('#sqRoom').selectOption('Quad Sharing (4 persons)'); await page.getByRole('button', { name: 'Preview PDF' }).click(); expect((await s.pdf())[0]).toContain('Room Sharing:|Quad Sharing (4 persons)');
  let asked = ''; page.on('dialog', d => { asked = d.message(); d.dismiss(); });
  await page.evaluate(() => sqSelectAll()); await page.locator('#sqSendBtn').click(); await expect.poll(() => asked).toContain('all 2 selected leads'); expect(s.sends).toHaveLength(0);
  await page.evaluate(() => { sqSelectNoneBtn(); _sqSelectedIds.add('1'); }); await page.locator('#sqSendBtn').click(); await expect(page.locator('#sqSendMsg')).toContainText('1 sent'); expect(s.sends[0]).toContain('INR 19,500'); expect(s.sends[0]).toContain('Room sharing: Quad Sharing (4 persons)');
  await page.locator('#sqSource').selectOption('pkg-3'); await expect(box.locator('.kc-r')).toHaveCount(0);
  expect(s.errors).toEqual([]);
});
test('a phone: the charge rows fit; other accounts see none of it', async ({ page }) => {
  let s = await open(page, { width: 390 }); await page.evaluate(() => openItinModal(7)); const box = page.locator('#itinCharges'); await sample(box);
  expect(await box.evaluate(e => e.scrollWidth <= e.clientWidth && e.getBoundingClientRect().right <= innerWidth)).toBe(true); expect(s.errors).toEqual([]);
  await page.unrouteAll(); s = await open(page, { kmc: false }); await page.evaluate(() => openItinModal(7)); await expect(box).toBeHidden(); await expect(box.locator('.kc-a')).toHaveCount(0);
  await page.locator('#itinPreviewBtn').click(); const all = (await s.pdf()).join('|'); expect(all).not.toMatch(/TERM-1-|Cancellation Policy/); expect(all).toContain('This quotation is valid'); expect(s.errors).toEqual([]);
});
