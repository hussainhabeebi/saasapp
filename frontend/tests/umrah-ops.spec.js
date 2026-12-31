// 🕌 Umrah & Visa Ops (umrah-ops.html + the Travel Agency 🧩 Modules tab). The /umrah-ops/* calls are
// answered by the real worker handler (cloudflare-worker/umrah-ops-routes.js) on an in-memory
// SQLite database, so these exercise the page and the server rules together.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import zlib from 'node:zlib';
import fs from 'node:fs';
import { handleUmrahOps } from '../../cloudflare-worker/umrah-ops-routes.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WORKER = 'https://leadvyne-api-proxy.leadvyne.workers.dev';
const UO = 'file://' + path.resolve(__dirname, '../umrah-ops.html') + '?client=7&token=boss@x.com';
const TA = 'file://' + path.resolve(__dirname, '../travel-agency.html') + '?client=7&token=boss@x.com&tab=modules';
const ids = { packages: 'tp', bookings: 'tb', cases: 'tc', itineraries: 'ti', umrah_groups: 'tu' };

// The Departures list starts from today, so trips are dated relative to it (fixed dates expire).
const inDays = n => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
const fdate = iso => new Date(iso + 'T00:00:00Z').toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });

function d1() {
  const db = new DatabaseSync(':memory:');
  const norm = a => a.map(v => v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v);
  const exec = (sql, args, mode) => {
    const st = db.prepare(sql);
    if (mode === 'first') { const r = st.get(...norm(args)); return r ? { ...r } : null; }
    if (mode === 'all') return { results: st.all(...norm(args)).map(r => ({ ...r })) };
    const r = st.run(...norm(args)); return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
  };
  const stmt = (sql, args = []) => ({ sql, args, bind: (...a) => stmt(sql, a), first: async () => exec(sql, args, 'first'), all: async () => exec(sql, args, 'all'), run: async () => exec(sql, args, 'run') });
  return { prepare: sql => stmt(sql), batch: async list => { db.exec('BEGIN'); try { const o = list.map(s => exec(s.sql, s.args, 'run')); db.exec('COMMIT'); return o; } catch (e) { db.exec('ROLLBACK'); throw e; } } };
}

async function backend(page, clientExtra = {}) {
  const client = { Id: 7, client_name: 'Al Test Tours', ta_enabled: 'Yes', ta_table_ids: JSON.stringify(ids), authentik_email: 'boss@x.com', team_emails: 'boss@x.com,sales@x.com', ...clientExtra };
  const files = new Map();
  const env = { DB: d1(), GEMINI_API_KEY: 'test', UMRAH_DOCS: { put: async (k, b, o) => files.set(k, { b, o }), get: async k => files.has(k) ? { body: files.get(k).b, httpMetadata: files.get(k).o?.httpMetadata } : null, delete: async k => files.delete(k) } };
  const deps = {
    requireSession: async req => { const t = (req.headers.get('Authorization') || '').slice(7); return t ? { cid: '7', email: t } : null; },
    getClientById: async () => client, ensureClientColumns: async () => {}, patchClientFields: async (e, id, f) => Object.assign(client, f),
    // 🧰 Pro tools: a fake passport reader (ICAO specimen MRZ) and a fake WhatsApp sender.
    gemini: async () => JSON.stringify({ full_name: 'Anna Erikson', passport_no: 'L898902CB', nationality: 'Utopian', mrz_line1: 'P<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<', mrz_line2: 'L898902C36UTO7408122F2804154ZE184226B<<<<<18' }),
    waSend: async (e, c, cid, body) => { (client._wa ||= []).push(body); return 'wamid.1'; },
    json: (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'Content-Type': 'application/json' } }),
  };
  await page.addInitScript(() => { window.TK_UNDO_MS = 80; });   // Undo window shortened for tests
  await page.route('**/*', async route => {
    const req = route.request(), url = req.url();
    if (url.startsWith('file://')) return route.continue();
    if (!url.startsWith(WORKER)) return route.abort();
    const u = new URL(url);
    if (u.pathname.startsWith('/umrah-ops/')) {
      const res = await handleUmrahOps(new Request(url, { method: req.method(), headers: req.headers(), body: ['GET', 'HEAD'].includes(req.method()) ? undefined : req.postDataBuffer() }), env, deps);
      return route.fulfill({ status: res.status, headers: Object.fromEntries(res.headers), body: Buffer.from(await res.arrayBuffer()) });
    }
    if (u.pathname.endsWith('/records/7')) return route.fulfill({ json: client });
    if (u.pathname.includes('/meta/')) return route.fulfill({ status: 404, json: { msg: 'Not found' } });
    return route.fulfill({ json: { list: [] } });
  });
  return client;
}

test('Travel Agency → Modules: Umrah Ops is hidden until activated, then its tab appears', async ({ page }) => {
  const client = await backend(page);
  await page.goto(TA, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#taUoCard')).toContainText('Umrah & Visa Ops');
  await expect(page.locator('#taUoCard')).toContainText('Off');
  await expect(page.locator('#taUoTab')).toBeHidden();
  await page.click('#taUoToggleBtn');
  await expect(page.locator('#taUoCard')).toContainText('Active');
  await expect(page.locator('#taUoTab')).toBeVisible();
  expect(client.umrah_ops_enabled).toBe('Yes');
});

test('Umrah Ops page refuses to open before activation', async ({ page }) => {
  await backend(page);
  await page.goto(UO, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#app')).toContainText("isn't activated");
  await expect(page.locator('#tabs')).toBeHidden();
});

test('departure → family booking with a free child → payment → visa queue → Excel manifest', async ({ page }) => {
  await backend(page, { umrah_ops_enabled: 'Yes' });
  await page.goto(UO, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#tabs')).toContainText('Departures');
  // New departure with a 25-seat VIP bus.
  await page.click('text=🚌 Departures');
  await page.click('button:has-text("+ New departure")');
  const f = page.locator('#depF'), depart = inDays(30);
  await f.locator('[name=package]').selectOption('7 days VIP');
  await f.locator('[name=depart_date]').fill(depart);
  await f.locator('[name=return_date]').fill(inDays(36));
  await f.locator('[name=rate_adult]').fill('850');
  await f.locator('[name=visa_rate]').fill('450');
  await f.locator('.busrow [name=bus_type]').selectOption('vip');
  await page.click('#modal button:has-text("Save")');
  await expect(page.locator('#app')).toContainText('7 days VIP · ' + fdate(depart));
  await expect(page.locator('#app')).toContainText('25 free of 25');
  // Family of four, one child free.
  await page.click('button:has-text("+ New booking")');
  await page.locator('#bkHead [name=main_phone]').fill('+974 5550 0000');
  const names = ['Father', 'Mother', 'Son', 'Kid'];
  for (let i = 0; i < 4; i++) {
    if (i) await page.click('button:has-text("+ Add traveller")');
    const card = page.locator(`#pxList .px[data-i="${i}"]`);
    await card.locator('[data-k=full_name]').fill(names[i]);
    await card.locator('[data-k=passport_no]').fill('P' + (100 + i));
  }
  await page.locator('#pxList .px[data-i="3"] [data-k=pax_type]').selectOption('child');
  await page.locator('#pxList .px[data-i="3"] [data-k=chargeable]').uncheck();
  await expect(page.locator('#bkSum')).toContainText('QAR 4,350');
  await page.click('#bkSave');
  await expect(page.locator('#modal')).toContainText('UB-000001');
  await expect(page.locator('#modal')).toContainText('4 pax / 4 seats');
  // Advance by Fawran → partial.
  await page.click('#modal button:has-text("+ Take payment")');
  await page.locator('#payF [name=amount]').fill('1000');
  await page.locator('#payF [name=method]').selectOption('Fawran');
  const popup = page.waitForEvent('popup');
  await page.click('#modal button:has-text("Save & print receipt")');
  const receipt = await popup;
  await expect(receipt.locator('body')).toContainText('Qatari Riyals One Thousand Only');
  await receipt.close();
  await expect(page.locator('#modal')).toContainText('RC-000001');
  await expect(page.locator('#modal')).toContainText('Partial');
  await page.click('#modal .mh button:has-text("✕")');
  await expect(page.locator('#app')).toContainText('21 free of 25');
  // The same passport can't go on this departure twice.
  await page.click('button:has-text("+ New booking")');
  await page.locator('#pxList [data-k=full_name]').fill('Copy');
  await page.locator('#pxList [data-k=passport_no]').fill('P100');
  await page.click('#bkSave');
  await expect(page.locator('#bkErr')).toContainText('already booked');
  await page.click('#modal .mh button:has-text("✕")');
  // Four linked visas in the queue, paid through the booking.
  await page.click('text=🛂 Visas');
  await expect(page.locator('#app tbody tr')).toHaveCount(4);
  await expect(page.locator('#app')).toContainText('via booking');
  // Manifest as Excel.
  await page.click('text=🚌 Departures');
  await page.click('tr.click');
  const dl = page.waitForEvent('download');
  await page.click('button:has-text("⬇️ Excel")');
  const file = await dl;
  expect(file.suggestedFilename()).toBe(`manifest-${depart}-7_days_VIP.xlsx`);
});

test.describe('travel workspace nav', () => {
  test.use({ viewport: { width: 1400, height: 900 } });
  const dashboardUrl = 'file://' + path.resolve(__dirname, '../dashboard.html');
  async function open(page, rec) {
    await page.route('**/*', route => (route.request().url().startsWith('file://') ? route.continue() : route.abort()));
    await page.goto(dashboardUrl, { waitUntil: 'domcontentloaded' });
    await page.evaluate(rec => {
      document.getElementById('app').classList.add('show');
      document.getElementById('gate')?.style.setProperty('display', 'none');
      try { localStorage.removeItem('lv_travel_view_7'); } catch (e) {}
      // @ts-ignore
      clientId = 7; clientRecord = rec; sessionToken = 't'; myEmail = ''; allLeads = [];
      // @ts-ignore
      applyTheme(rec.industry); navigate('travelhome');
    }, rec);
  }
  test('Umrah & Visa Ops shows under Operations only once activated, and follows the Modules switch', async ({ page }) => {
    await open(page, { industry: 'travel', ta_enabled: 'Yes' });
    const item = page.locator('#travelNav .dnTab[data-page="tvumrahops"]');
    await expect(page.locator('#travelNav')).toBeVisible();
    await expect(item).toHaveCount(0);
    await expect(page.locator('#travelNav .dnTab[data-page="tvmodules"]')).toHaveCount(1);
    // What the 'uo:settings' message from travel-agency.html does after "Activate module" (file://
    // pages report origin 'null', which that listener rightly rejects, so apply it directly).
    // @ts-ignore
    await page.evaluate(() => { clientRecord.umrah_ops_enabled = 'Yes'; tvBuildDesktopNav(); });
    await expect(item).toHaveCount(1);
    // @ts-ignore
    await page.evaluate(() => navigate('tvumrahops'));
    await expect(page.locator('#tvUmrahOpsFrame')).toHaveAttribute('src', /umrah-ops\.html\?client=7&token=t&embed=1/);
  });
  test('stays hidden while Travel Agency itself is off', async ({ page }) => {
    await open(page, { industry: 'travel', ta_enabled: 'No', umrah_ops_enabled: 'Yes' });
    await expect(page.locator('#travelNav .dnTab[data-page="tvumrahops"]')).toHaveCount(0);
  });
});

test('Visas: the small Edit button changes a standalone visa\'s price and the balance follows', async ({ page }) => {
  await backend(page, { umrah_ops_enabled: 'Yes' });
  await page.goto(UO, { waitUntil: 'domcontentloaded' });
  await page.click('text=🛂 Visas');
  await page.click('button:has-text("+ New visa application")');
  await page.locator('#vF [name=price]').fill('550');
  await page.locator('.vapp').first().locator('[name=full_name]').fill('Zuhara Usman');
  await page.click('#modal button:has-text("Create")');
  await expect(page.locator('#app tbody tr')).toContainText('550');
  await page.click('#app tbody tr button:has-text("Edit")');
  await expect(page.locator('#veF [name=price]')).toHaveValue('550');
  await page.locator('#veF [name=price]').fill('600');
  await page.locator('#veF [name=discount]').fill('25');
  // Applicant and visa details are edited in the same form.
  await expect(page.locator('#veF [name=full_name]')).toHaveValue('Zuhara Usman');
  await page.locator('#veF [name=full_name]').fill('ZUHARA USMAN K');
  await page.locator('#veF [name=passport_no]').fill('an708990');
  await page.locator('#veF [name=nationality]').fill('INDIA');
  const types = await page.locator('#veF [name=visa_type] option').allTextContents();
  await page.locator('#veF [name=visa_type]').selectOption(types[types.length - 1]);
  await page.click('#modal button:has-text("Save")');
  await expect(page.locator('#app tbody tr')).toContainText('575');
  await expect(page.locator('#app tbody tr')).toContainText('ZUHARA USMAN K');
  await expect(page.locator('#app tbody tr')).toContainText('AN708990 INDIA');
  await expect(page.locator('#app tbody tr')).toContainText(types[types.length - 1]);
  await page.click('#app tbody tr button:has-text("Open")');
  await page.click('#modal button:has-text("History")');
  await expect(page.locator('#modal')).toContainText('price: 550→600');
  await expect(page.locator('#modal')).toContainText('full_name: Zuhara Usman→ZUHARA USMAN K');
  await expect(page.locator('#modal')).toContainText('passport_no: →AN708990');
  await page.click('#modal button:has-text("✕")');
  // Customer pays 700 → Overpaid by 125; the popup offers to correct the price or refund the extra.
  await page.click('#app tbody tr button:has-text("Open")');
  await page.click('#modal button:has-text("+ Take payment")');
  await page.locator('#payF [name=amount]').fill('700');
  await page.locator('#payF [name=method]').selectOption({ index: 0 });
  const popup = page.waitForEvent('popup');
  await page.click('#modal button:has-text("Save & print receipt")');
  await (await popup).close();
  await expect(page.locator('#app tbody tr')).toContainText('Overpaid · +QAR 125');
  await page.click('#app tbody tr button:has-text("Open")');
  await expect(page.locator('#modal')).toContainText('QAR 125 extra');
  await page.click('#modal button:has-text("Refund QAR 125")');
  await expect(page.locator('#rfF [name=deduction]')).toHaveValue('575');
  await page.click('#modal button:has-text("Cancel")');
  // Correcting the price instead: the form previews the result before saving.
  await page.click('#app tbody tr button:has-text("Open")');
  await page.click('#modal button:has-text("Correct price")');
  await page.locator('#veF [name=price]').fill('725');
  await expect(page.locator('#vePrev')).toContainText('Paid');
  await expect(page.locator('#vePrev')).not.toContainText('Overpaid');
  await page.click('#modal button:has-text("Save")');
  await expect(page.locator('#app tbody tr')).toContainText('Paid');
  await expect(page.locator('#app tbody tr')).not.toContainText('Overpaid');
});

// A real (deflate-compressed) .xlsx, the way Excel saves it: shared strings, a title row above the header.
function xlsx(rows) {
  const strs = [], si = v => { let i = strs.indexOf(v); if (i < 0) { strs.push(v); i = strs.length - 1; } return i; };
  const col = i => String.fromCharCode(65 + i), xe = v => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const sheet = `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows.map((r, ri) => r ? `<row r="${ri + 1}">${r.map((v, ci) => v === '' ? '' : typeof v === 'number' ? `<c r="${col(ci)}${ri + 1}"><v>${v}</v></c>` : `<c r="${col(ci)}${ri + 1}" t="s"><v>${si(v)}</v></c>`).join('')}</row>` : '').join('')}</sheetData></worksheet>`;
  const files = {
    '[Content_Types].xml': '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
    'xl/workbook.xml': '<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Trip" sheetId="1" r:id="rId7"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId7" Type="worksheet" Target="worksheets/trip.xml"/></Relationships>',
    'xl/worksheets/trip.xml': sheet,
    'xl/sharedStrings.xml': `<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${strs.map(v => `<si><t>${xe(v)}</t></si>`).join('')}</sst>`,
  };
  const parts = [], central = []; let off = 0;
  for (const [name, text] of Object.entries(files)) {
    const nm = Buffer.from(name), raw = Buffer.from(text), data = zlib.deflateRawSync(raw), crc = zlib.crc32 ? zlib.crc32(raw) : 0;
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(8, 8); h.writeUInt32LE(crc, 14); h.writeUInt32LE(data.length, 18); h.writeUInt32LE(raw.length, 22); h.writeUInt16LE(nm.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(8, 10); c.writeUInt32LE(crc, 16); c.writeUInt32LE(data.length, 20); c.writeUInt32LE(raw.length, 24); c.writeUInt16LE(nm.length, 28); c.writeUInt32LE(off, 42);
    parts.push(h, nm, data); central.push(c, nm); off += 30 + nm.length + data.length;
  }
  const cd = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...parts, cd, end]);
}

// Already departed: revenue is recognised and the cancellation policy is at 100%.
async function newDeparture(page) {
  await page.click('text=🚌 Departures');
  await page.click('button:has-text("+ New departure")');
  const f = page.locator('#depF');
  await f.locator('[name=depart_date]').fill(inDays(-10));   // a fixed date stops counting as a current trip after 30 days
  await f.locator('[name=rate_adult]').fill('650');
  await f.locator('[name=visa_rate]').fill('450');
  await page.click('#modal button:has-text("Save")');
  await expect(page.locator('#app')).toContainText('free of');
}

test('Import: an Excel trip sheet with a title row, totals and a Family column is imported in sheet order', async ({ page }) => {
  await backend(page, { umrah_ops_enabled: 'Yes' });
  await page.goto(UO, { waitUntil: 'domcontentloaded' });
  await newDeparture(page);
  const buf = xlsx([
    ['AL QSWAA — 30 NOV TRIP'],
    null,
    ['Sr', 'Name', 'Passport No', 'Passport Expiry', 'Nationality', 'Mobile', 'Family / bachelor', 'Visa price', 'Group No'],
    [1, 'JAFAR SATHIK', 'M1234567', 47000, 'INDIA', '55001122', 'Family', 450, 'F1'],
    [2, 'NISVAN FATHIMA', 'M7654321', '12/05/2030', 'INDIA', '', 'Family', 450, 'F1'],
    [3, 'EYAD HAYTHAM', 'K1111111', 47500, 'SUDAN', '55003344', 'Bachelor', 450, 'B1'],
    [4, 'ZUHARA USMAN', 'AN708990', 47600, 'INDIA', '55005566', 'Family', 450, 'F2'],
    ['', 'Pipeline Value (Active)', '', '', '', '', '', 1800, ''],
    ['', 'Weighted Forecast', '', '', '', '', '', 900, ''],
  ]);
  await page.click('button:has-text("Import sheet")');
  await page.locator('#impFileIn').setInputFiles({ name: 'trip.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: buf });
  // Header found below the title; "Family / bachelor" is not used as the group key, "Visa price" is not a visa number.
  await expect(page.locator('#impHr')).toHaveValue('2');
  await expect(page.locator('#impMap [data-f=group]')).toHaveValue('8');
  await expect(page.locator('#impMap [data-f=visa_number]')).toHaveValue('-1');
  await expect(page.locator('#impMap [data-f=phone]')).toHaveValue('5');
  // Preview: 3 bookings in sheet order, totals rows flagged and unticked.
  const rows = page.locator('#impRows tr');
  await expect(rows).toHaveCount(5);
  await expect(rows.nth(0)).toContainText('JAFAR SATHIK');
  await expect(rows.nth(0)).toContainText('4–5');
  await expect(rows.nth(3)).toContainText('looks like a total');
  await expect(rows.nth(3).locator('input')).not.toBeChecked();
  await expect(page.locator('#impCount')).toHaveText('3 bookings · 4 travellers will be imported');
  await page.click('#impGo');
  await expect(page.locator('#impErr')).toContainText('3 bookings created');
  await page.click('#modal button:has-text("Cancel")');
  const bk = page.locator('#bkTable tbody tr');
  await expect(bk).toHaveCount(3);
  await expect(bk.nth(0)).toContainText('UB-000001');
  await expect(bk.nth(0)).toContainText('JAFAR SATHIK, NISVAN FATHIMA');
  await expect(bk.nth(2)).toContainText('ZUHARA USMAN');
  await expect(page.locator('#app')).not.toContainText('Pipeline Value');
  // Passport expiry from the Excel date serial (47000 → 4 Sep 2028).
  await bk.nth(0).click();
  await expect(page.locator('#modal')).toContainText(/exp 04 Sept? 2028/);
});

test('Departure: summary per trip and per bus, Edit button with discount, cancelled hidden', async ({ page }) => {
  await backend(page, { umrah_ops_enabled: 'Yes' });
  await page.goto(UO, { waitUntil: 'domcontentloaded' });
  await newDeparture(page);
  await page.click('button:has-text("+ Add bus")');
  await page.locator('#busF [name=label]').fill('Bus 2');
  await page.click('#modal button:has-text("Save")');
  const book = async (names, bus) => {
    await page.click('button:has-text("+ New booking")');
    if (bus) { const sel = page.locator('#bkHead [name=bus_id]'); await sel.selectOption(await sel.locator('option', { hasText: bus }).getAttribute('value')); }
    for (let i = 0; i < names.length; i++) {
      if (i) await page.click('button:has-text("+ Add traveller")');
      await page.locator(`#pxList .px[data-i="${i}"] [data-k=full_name]`).fill(names[i]);
      await page.locator(`#pxList .px[data-i="${i}"] [data-k=passport_no]`).fill('P' + names[i]);
    }
    await page.click('#bkSave');
    await expect(page.locator('#modal')).toContainText('UB-');
    await page.click('#modal .mh button:has-text("✕")');
  };
  await book(['Ali', 'Sara']);
  await book(['Omar'], 'Bus 2');
  await book(['Junk']);
  // Cancel the junk booking: it disappears behind a toggle.
  await page.locator('#bkTable tbody tr', { hasText: 'Junk' }).click();
  page.once('dialog', d => d.accept('test'));
  await page.click('#modal button:has-text("Cancel booking")');
  await page.locator('#modal .mh button:has-text("✕")').click().catch(() => {});
  await expect(page.locator('#bkTable tbody tr')).toHaveCount(2);
  await page.click('button:has-text("Show cancelled (1)")');
  await expect(page.locator('#bkTable tbody tr')).toHaveCount(3);
  await page.click('button:has-text("Hide cancelled")');
  // Whole-trip summary: 3 travellers, 3 × (650 + 450) billed.
  await expect(page.locator('#depSum')).toContainText('Whole trip');
  await expect(page.locator('#depSum')).toContainText('Travellers3');
  await expect(page.locator('#depSum')).toContainText('QAR 3,300');
  // One bus at a time.
  await page.click('#busSwitch button:has-text("Bus 2")');
  await expect(page.locator('#depSum')).toContainText('Summary · Bus 2');
  await expect(page.locator('#depSum')).toContainText('Travellers1');
  await expect(page.locator('#depSum')).toContainText('QAR 1,100');
  await expect(page.locator('#bkTable tbody tr')).toHaveCount(1);
  await page.click('#busSwitch button:has-text("Whole trip")');
  // Discount from the row's Edit button.
  await page.locator('#bkTable tbody tr', { hasText: 'Ali' }).locator('button:has-text("Edit")').click();
  await page.locator('#bkHead [name=discount]').fill('200');
  await page.click('#bkSave');
  await expect(page.locator('#modal')).toContainText('− QAR 200');
  await page.click('#modal .mh button:has-text("✕")');
  await expect(page.locator('#bkTable tbody tr', { hasText: 'Ali' })).toContainText('discount QAR 200');
  await expect(page.locator('#depSum')).toContainText('QAR 3,100');
  await expect(page.locator('#depSum')).toContainText('after QAR 200 discount');
});

test('Import template round-trips, and duplicate passports are flagged before import', async ({ page }) => {
  await backend(page, { umrah_ops_enabled: 'Yes' });
  await page.goto(UO, { waitUntil: 'domcontentloaded' });
  await newDeparture(page);
  await page.click('button:has-text("Import sheet")');
  const dl = page.waitForEvent('download');
  await page.click('button:has-text("Download import template")');
  const file = await dl;
  expect(file.suggestedFilename()).toBe('Umrah import template.xlsx');
  const tpl = fs.readFileSync(await file.path());
  // The template maps itself: every column is recognised.
  await page.locator('#impFileIn').setInputFiles({ name: 'tpl.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: tpl });
  await expect(page.locator('#impHr')).toHaveValue('0');
  for (const [f, i] of [['group', 0], ['full_name', 1], ['passport_no', 2], ['passport_expiry', 3], ['nationality', 4], ['gender', 5], ['dob', 6], ['phone', 7], ['relationship', 8], ['pax_type', 9], ['visa_number', 10]])
    await expect(page.locator(`#impMap [data-f=${f}]`)).toHaveValue(String(i));
  await expect(page.locator('#impCount')).toHaveText('2 bookings · 4 travellers will be imported');
  await page.click('#impGo');
  await expect(page.locator('#impErr')).toContainText('2 bookings created');
  await page.click('#modal button:has-text("Cancel")');
  await page.locator('#bkTable tbody tr').first().click();
  await expect(page.locator('#modal')).toContainText('AYAAN MOHAMMED');
  await expect(page.locator('#modal')).toContainText('Child');
  await page.click('#modal .mh button:has-text("✕")');
  // Same sheet again, plus one passport typed twice: already-booked and repeated rows start unticked.
  const again = xlsx([
    ['Group No', 'Full name', 'Passport No', 'Mobile'],
    ['F1', 'MOHAMMED ABDUL RAHMAN', 'N1234567', '+974 5550 1111'],
    ['X1', 'NEW PERSON', 'Z5555555', '+974 5550 3333'],
    ['X2', 'NEW PERSON AGAIN', 'z555 5555', '+974 5550 4444'],
  ]);
  await page.click('button:has-text("Import sheet")');
  await page.locator('#impFileIn').setInputFiles({ name: 'again.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: again });
  const rows = page.locator('#impRows tr');
  await expect(rows.nth(0)).toContainText('already on this trip · UB-000001');
  await expect(rows.nth(0).locator('input')).not.toBeChecked();
  await expect(rows.nth(1).locator('input')).toBeChecked();
  await expect(rows.nth(2)).toContainText('also in row 3');
  await expect(rows.nth(2).locator('input')).not.toBeChecked();
  await expect(page.locator('#impCount')).toHaveText('1 booking · 1 travellers will be imported');
  await page.click('#modal button:has-text("Cancel")');
  // On another upcoming trip the same passport is a warning only.
  await page.click('button:has-text("← All departures")');
  await page.click('button:has-text("+ New departure")');
  await page.locator('#depF [name=depart_date]').fill(inDays(60));
  await page.click('#modal button:has-text("Save")');
  await expect(page.locator('#app')).toContainText('free of');
  await page.click('button:has-text("Import sheet")');
  await page.locator('#impFileIn').setInputFiles({ name: 'again.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: again });
  await expect(rows.nth(0)).toContainText('also booked:');
  await expect(rows.nth(0)).toContainText('UB-000001');
  await expect(rows.nth(0).locator('input')).toBeChecked();
});

test('Balance due list with logged WhatsApp reminders; closing a trip locks it until a manager reopens it', async ({ page }) => {
  await backend(page, { umrah_ops_enabled: 'Yes' });
  await page.goto(UO, { waitUntil: 'domcontentloaded' });
  await page.evaluate(() => { const o = window.open; window.open = (u, ...a) => { if (String(u).startsWith('https://wa.me/')) { window._wa = u; return null; } return o.call(window, u, ...a); }; });
  await page.click('text=🚌 Departures');
  await page.click('button:has-text("+ New departure")');
  await page.locator('#depF [name=depart_date]').fill('2026-01-10');
  await page.locator('#depF [name=return_date]').fill('2026-01-15');
  await page.locator('#depF [name=rate_adult]').fill('650');
  await page.click('#modal button:has-text("Save")');
  await expect(page.locator('#app')).toContainText('free of');
  for (const [n, ph] of [['Ali', '55501111'], ['Omar', '55502222']]) {
    await page.click('button:has-text("+ New booking")');
    await page.locator('#bkHead [name=main_phone]').fill(ph);
    await page.locator('#pxList .px[data-i="0"] [data-k=full_name]').fill(n);
    await page.locator('#pxList .px[data-i="0"] [data-k=passport_no]').fill('P' + n);
    await page.click('#bkSave');
    await expect(page.locator('#modal')).toContainText('UB-');
    await page.click('#modal .mh button:has-text("✕")');
  }
  // Omar pays in full; Ali still owes.
  await page.locator('#bkTable tbody tr', { hasText: 'Omar' }).first().click();
  await page.click('#modal button:has-text("+ Take payment")');
  await page.locator('#payF [name=method]').selectOption({ index: 0 });
  const pop = page.waitForEvent('popup').catch(() => null);
  await page.click('#modal button:has-text("Save & print receipt")');
  await pop;
  await expect(page.locator('#modal')).toContainText('Payments Paid');
  await page.click('#modal .mh button:has-text("✕")');
  await expect(page.locator('#balDue')).toContainText('1 booking');
  await expect(page.locator('#balDue')).not.toContainText('Omar');
  await page.locator('#balDue tr', { hasText: 'Ali' }).locator('button:has-text("Remind")').click();
  await expect(page.locator('#balDue tr', { hasText: 'Ali' })).toContainText('1×');
  const wa = await page.evaluate(() => window._wa);
  expect(wa).toContain('https://wa.me/97455501111?text=');
  expect(decodeURIComponent(wa)).toContain('has a balance of QAR');
  // Close: the open balance is listed, the manager closes anyway.
  await page.click('button:has-text("Close trip")');
  await expect(page.locator('#closeChecks')).toContainText('1 booking(s) still owe');
  await page.locator('#closeNote').fill('Ali to pay in office');
  await page.click('#modal button:has-text("Close anyway")');
  await expect(page.locator('#tripClosed')).toContainText('Trip closed');
  await expect(page.locator('#tripClosed')).toContainText('received QAR');
  await expect(page.locator('button:has-text("+ New booking")')).toHaveCount(0);
  await expect(page.locator('#app tbody tr button:has-text("Edit")')).toHaveCount(0);
  await page.locator('#bkTable tbody tr', { hasText: 'Ali' }).first().click();
  await expect(page.locator('#modal')).toContainText('This trip is closed');
  await expect(page.locator('#modal button:has-text("+ Take payment")')).toHaveCount(0);
  await page.click('#modal .mh button:has-text("✕")');
  // The server refuses changes too.
  const err = await page.evaluate(async () => { try { await api('POST', '/umrah-ops/payments', { target_type: 'booking', target_id: S.dep.bookings[0].id, amount: 10, method: S.cfg.payment_methods[0] }); return ''; } catch (e) { return e.message; } });
  expect(err).toContain('trip is closed');
  // Reopen with a reason.
  page.once('dialog', d => d.accept('Late payment to record'));
  await page.click('#tripClosed button:has-text("Reopen")');
  await expect(page.locator('#tripClosed')).toHaveCount(0);
  await expect(page.locator('button:has-text("+ New booking")')).toHaveCount(1);
});

test('Booking: each traveller picks a visa type and a customer-specific visa price', async ({ page }) => {
  await backend(page, { umrah_ops_enabled: 'Yes' });
  await page.goto(UO, { waitUntil: 'domcontentloaded' });
  await newDeparture(page); // adult 650, visa 450
  await page.click('button:has-text("+ New booking")');
  const c0 = page.locator('#pxList .px[data-i="0"]');
  await c0.locator('[data-k=full_name]').fill('SARA SHOUKATH ALI');
  await expect(c0.locator('[data-k=visa_type]')).toHaveValue('Saudi Umrah');
  await expect(c0.locator('[data-k=visa_price]')).toHaveAttribute('placeholder', /450/);
  await c0.locator('[data-k=visa_price]').fill('380');
  await page.click('button:has-text("+ Add traveller")');
  const c1 = page.locator('#pxList .px[data-i="1"]');
  await c1.locator('[data-k=full_name]').fill('ALI AHMED');
  await c1.locator('[data-k=visa_type]').selectOption('Saudi multiple entry');
  await c1.locator('[data-k=visa_price]').fill('550');
  // A traveller who already has a visa: no type / price, existing visa no. instead.
  await page.click('button:has-text("+ Add traveller")');
  const c2 = page.locator('#pxList .px[data-i="2"]');
  await c2.locator('[data-k=full_name]').fill('OWN VISA');
  await c2.locator('[data-k=visa_need]').selectOption('existing');
  await expect(c2.locator('[data-k=visa_price]')).toHaveCount(0);
  await expect(c2.locator('[data-k=visa_number]')).toHaveCount(1);
  // 3 × 650 + 380 + 550
  await expect(page.locator('#bkSum')).toContainText('1 × Saudi Umrah @ QAR 380');
  await expect(page.locator('#bkSum')).toContainText('1 × Saudi multiple entry @ QAR 550');
  await expect(page.locator('#bkSum')).toContainText('QAR 2,880');
  await page.click('#bkSave');
  await expect(page.locator('#modal')).toContainText('Saudi Umrah · QAR 380');
  await expect(page.locator('#modal')).toContainText('Saudi multiple entry · QAR 550');
  await expect(page.locator('#modal')).toContainText('QAR 2,880');
  // Change the price later: booking total and the linked visa application follow.
  await page.click('#modal button:has-text("Edit booking / discount")');
  await page.locator('#pxList .px[data-i="0"] [data-k=visa_price]').fill('');
  await expect(page.locator('#bkSum')).toContainText('1 × Saudi Umrah @ QAR 450');
  await page.click('#bkSave');
  await expect(page.locator('#modal')).toContainText('Saudi Umrah · QAR 450');
  await expect(page.locator('#modal')).toContainText('QAR 2,950');
  await page.click('#modal .mh button:has-text("✕")');
  await page.click('text=🛂 Visas');
  await expect(page.locator('#app tbody tr', { hasText: 'ALI AHMED' })).toContainText('Saudi multiple entry');
});

test('Cross-links: booking ↔ visa ↔ trip ↔ receipt ↔ refund all open each other', async ({ page }) => {
  await backend(page, { umrah_ops_enabled: 'Yes' });
  await page.goto(UO, { waitUntil: 'domcontentloaded' });
  await newDeparture(page);
  await page.click('button:has-text("+ New booking")');
  await page.locator('#bkHead [name=main_phone]').fill('55501111');
  await page.locator('#pxList .px[data-i="0"] [data-k=full_name]').fill('LINK TEST');
  await page.click('#bkSave');
  await expect(page.locator('#modal')).toContainText('UB-000001');
  // 👤 The traveller (main contact with a mobile) now has a Travellers profile.
  await expect(page.locator('#modal')).toContainText('In Travellers');
  // Take a payment so there is a receipt to link from.
  await page.click('#modal button:has-text("+ Take payment")');
  await page.locator('#payF [name=amount]').fill('100');
  await page.locator('#payF [name=method]').selectOption({ index: 0 });
  const pop = page.waitForEvent('popup'); await page.click('#modal button:has-text("Save & print receipt")'); await (await pop).close();
  await expect(page.locator('#modal')).toContainText('UB-000001');
  // Booking → its visa application.
  await page.click('#modal a.xl:has-text("UV-")');
    await expect(page.locator('#modal .mh h3')).toContainText('LINK TEST');
  // Visa → back to its booking (and trip).
  await page.click('#modal a.xl:has-text("UB-000001") >> nth=0');
  await expect(page.locator('#modal .mh h3')).toContainText('UB-000001');
  await expect(page.locator('#depSum')).toBeVisible();
  // Booking → trip.
  await page.click('#modal .sub a.xl');
  await expect(page.locator('#modal')).toBeHidden();
  await expect(page.locator('#bkTable')).toContainText('LINK TEST');
  // Payments tab: receipt "For" → booking; refund "For" → booking.
  await page.locator('#bkTable tbody tr').first().click();
  await page.click('#modal button:has-text("Request refund")');
  // The cancellation policy pre-fills the deduction (trip already departed → 100%); staff can override it.
  await expect(page.locator('#rfF [name=deduction]')).toHaveValue('100');
  await expect(page.locator('#rfF [name=deduction_reason]')).toHaveValue(/Cancellation policy: 0 days before departure → 100%/);
  await page.locator('#rfF [name=deduction]').fill('0');
  await page.locator('#rfF [name=reason]').fill('Customer cancelled');
  await page.click('#modal button:text-is("Request")');
  await expect(page.locator('#modal')).toBeHidden();
  await page.click('#tabs >> text=💳 Payments');
  await page.click('h3:has-text("Receipts") ~ div a.xl:has-text("UB-000001")');
  await expect(page.locator('#modal .mh h3')).toContainText('UB-000001');
  await page.click('#modal .mh button:has-text("✕")');
  await page.click('#tabs >> text=💳 Payments');
  await page.click('h3:has-text("Refunds to action") ~ div a.xl');
  await expect(page.locator('#modal .mh h3')).toContainText('UB-000001');
});

test('Family groups: link separate bookings as one family, from the table, the popup and the import', async ({ page }) => {
  await backend(page, { umrah_ops_enabled: 'Yes' });
  await page.goto(UO, { waitUntil: 'domcontentloaded' });
  await newDeparture(page);
  // Import with "separate bookings, linked as one family".
  const buf = xlsx([
    ['Family / Group No', 'Full name', 'Passport No', 'Mobile'],
    ['F1', 'FATHIMA SOOPPY', 'A1000001', '+974 5550 1111'],
    ['F1', 'RASHID KOOTTAKKAL', 'A1000002', '+974 5550 2222'],
    ['B1', 'SOLO TRAVELLER', 'A1000003', '+974 5550 3333'],
    ['B2', 'SECOND SOLO', 'A1000004', '+974 5550 4444'],
  ]);
  await page.click('button:has-text("Import sheet")');
  await page.locator('#impFileIn').setInputFiles({ name: 'fam.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: buf });
  await expect(page.locator('#impMap [data-f=group]')).toHaveValue('0');
  await page.locator('#impMode').selectOption('link');
  await expect(page.locator('#impCount')).toHaveText('4 bookings · 4 travellers will be imported · 1 family linked');
  await page.click('#impGo');
  await expect(page.locator('#impErr')).toContainText('4 bookings created · 1 family linked');
  await page.click('#modal button:has-text("Cancel")');
  const rows = page.locator('#bkTable tbody tr');
  await expect(rows).toHaveCount(4);
  await expect(rows.nth(0)).toContainText('👪 FATHIMA SOOPPY family');
  await expect(rows.nth(1)).toContainText('👪 FATHIMA SOOPPY family');
  await expect(page.locator('#depSum')).toContainText('1 linked family');
  // Popup shows who they travel with, as links.
  await rows.nth(0).click();
  await expect(page.locator('#bkFamily')).toContainText('travelling with');
  await expect(page.locator('#bkFamily')).toContainText('RASHID KOOTTAKKAL');
  await page.click('#modal .mh button:has-text("✕")');
  // Link the two solos from the table's tick-boxes.
  await page.locator('#bkTable tbody tr', { hasText: 'SOLO TRAVELLER' }).locator('[data-fam]').check();
  await expect(page.locator('.tk-bulk')).toContainText('1 selected');
  await expect(page.locator('.tk-bulk button:has-text("Link as family")')).toHaveCount(0);
  await page.locator('#bkTable tbody tr', { hasText: 'SECOND SOLO' }).locator('[data-fam]').check();
  page.once('dialog', d => d.accept('Solo cousins'));
  await page.click('.tk-bulk button:has-text("Link as family")');
  await expect(page.locator('#bkTable tbody tr', { hasText: 'SECOND SOLO' })).toContainText('👪 Solo cousins');
  await expect(page.locator('#depSum')).toContainText('2 linked families');
  // Unlink one: a family of one is released too.
  await page.locator('#bkTable tbody tr', { hasText: 'SECOND SOLO' }).click();
  await page.click('#bkFamily button:has-text("Unlink")');   // no "are you sure?" — an Undo toast instead
  await expect(page.locator('#bkFamily')).toContainText('Same family as');
  await page.click('#modal .mh button:has-text("✕")');
  await expect(page.locator('#bkTable')).not.toContainText('Solo cousins');
  // Link from the popup's "Same family as" picker into the existing family.
  await page.locator('#bkTable tbody tr', { hasText: 'SOLO TRAVELLER' }).click();
  const v = await page.locator('#famWith option', { hasText: 'FATHIMA SOOPPY' }).first().getAttribute('value');
  await page.locator('#famWith').selectOption(v);
  page.once('dialog', d => d.accept());
  await page.click('#bkFamily button:has-text("Link")');
  await expect(page.locator('#bkTable tbody tr', { hasText: 'SOLO TRAVELLER' })).toContainText('👪 FATHIMA SOOPPY family');
  // Seat / family list export carries the family group.
  const ex = await page.evaluate(async () => api('GET', `/umrah-ops/export?departure_id=${S.depId}&kind=seats`));
  expect(ex.columns).toContain('Family group');
  expect(ex.rows.filter(r => r.includes('FATHIMA SOOPPY family')).length).toBe(3);
});

async function quickBooking(page, travellers, phone = '55501111') {
  await page.click('button:has-text("+ New booking")');
  await page.locator('#bkHead [name=main_phone]').fill(phone);
  for (let i = 0; i < travellers.length; i++) {
    if (i) await page.click('button:has-text("+ Add traveller")');
    const c = page.locator(`#pxList .px[data-i="${i}"]`);
    for (const [k, v] of Object.entries(travellers[i])) {
      const el = c.locator(`[data-k=${k}]`);
      if (await el.evaluate(e => e.tagName) === 'SELECT') await el.selectOption(v); else await el.fill(v);
    }
  }
  await page.click('#bkSave');
  await expect(page.locator('#modal .mh h3')).toContainText('UB-');
}

test('Policies: deposit rule, documents, guardian check, cancellation pre-fill, customer link and feedback', async ({ page }) => {
  await backend(page, { umrah_ops_enabled: 'Yes', client_name: 'Al Test Tours' });
  await page.goto(UO, { waitUntil: 'domcontentloaded' });
  await page.click('#tabs >> text=⚙️ Settings');
  await page.locator('#plusF [name=p_deposit]').fill('300');
  await page.locator('#p_docs').fill('Passport copy, Photo');
  await page.click('button:has-text("Save policies")');
  await expect(page.locator('#toast')).toContainText('Settings saved');
  await newDeparture(page);
  await quickBooking(page, [{ full_name: 'SARA ALI', gender: 'female', dob: '1990-01-01' }, { full_name: 'LITTLE ONE', dob: '2016-05-05', pax_type: 'child' }]);
  // Documents: tick Photo for Sara.
  await expect(page.locator('#modal')).toContainText('○ Photo');
  await page.locator('#modal tr', { hasText: '○ Passport copy' }).first().locator('button:has-text("Photo")').click();
  await expect(page.locator('#modal button:has-text("✓ Photo")')).toHaveCount(1);
  await page.click('#modal .mh button:has-text("✕")');
  await quickBooking(page, [{ full_name: 'ALONE KID', dob: '2012-02-02' }], '55502222');
  await expect(page.locator('#modal')).toContainText('Under 18 with no adult');
  await page.click('#modal .mh button:has-text("✕")');
  // Trip page: deposit due pills, documents and guardian count in the summary.
  await expect(page.locator('#bkTable tbody tr', { hasText: 'SARA ALI' })).toContainText('Deposit QAR 600 by');
  await expect(page.locator('#depSum')).toContainText('1 / 6');
  await expect(page.locator('#depSum')).toContainText('1 minor without an adult');
  // Cancellation policy pre-fills the refund deduction (trip already departed → 100%).
  await page.locator('#bkTable tbody tr', { hasText: 'SARA ALI' }).click();
  await page.click('#modal button:has-text("+ Take payment")');
  await page.locator('#payF [name=amount]').fill('600');
  await page.locator('#payF [name=method]').selectOption({ index: 0 });
  const pop = page.waitForEvent('popup'); await page.click('#modal button:has-text("Save & print receipt")'); await (await pop).close();
  await page.click('#modal button:has-text("Request refund")');
  await expect(page.locator('#rfF [name=deduction]')).toHaveValue('600');
  await page.click('#modal button:has-text("Cancel")');
  // Customer link → the customer's page (no login), then feedback.
  await page.locator('#bkTable tbody tr', { hasText: 'SARA ALI' }).click();
  const dlg = page.waitForEvent('dialog');
  await page.click('#modal button:has-text("Copy link")');
  const d = await dlg; const url = d.defaultValue(); await d.accept();
  expect(url).toMatch(/umrah-trip\.html\?t=[0-9a-f]{32}$/);
  await page.goto(url);
  await expect(page.locator('h1')).toContainText('Umrah');
  await expect(page.locator('#pay')).toContainText('600');
  await expect(page.locator('#travellers')).toContainText('LITTLE ONE');
  await expect(page.locator('#travellers')).toContainText('Still needed: Passport copy');
  await page.locator('.stars[data-k=overall] button[data-n="5"]').click();
  await page.locator('#fbText').fill('Excellent Ameer');
  await page.click('button:has-text("Send feedback")');
  await expect(page.locator('#fbMsg')).toContainText('Thank you');
  // Back in the app: feedback on the trip and the invite-again list.
  await page.goto(UO, { waitUntil: 'domcontentloaded' });
  await page.click('#tabs >> text=📈 Insights');
  await expect(page.locator('#insRebook')).toContainText('SARA ALI');
  await page.locator('#insTrips a.xl').first().click();
  await expect(page.locator('#tripFeedback')).toContainText('Excellent Ameer');
});

test('Rooms board, trip-day check-in, visa batch, daily cash-up and insights', async ({ page }) => {
  await backend(page, { umrah_ops_enabled: 'Yes' });
  await page.goto(UO, { waitUntil: 'domcontentloaded' });
  await newDeparture(page);
  await quickBooking(page, [{ full_name: 'HUSBAND', gender: 'male', blood_group: 'O+', medical_notes: 'Diabetic' }, { full_name: 'WIFE', gender: 'female' }]);
  await page.click('#modal button:has-text("+ Take payment")');
  await page.locator('#payF [name=amount]').fill('500');
  await page.locator('#payF [name=method]').selectOption('Cash');
  const pop = page.waitForEvent('popup'); await page.click('#modal button:has-text("Save & print receipt")'); await (await pop).close();
  await page.click('#modal .mh button:has-text("✕")');
  await quickBooking(page, [{ full_name: 'SOLO MAN', gender: 'male' }], '55503333');
  await page.click('#modal .mh button:has-text("✕")');
  // Rooms: auto-allocate keeps the couple together, the solo man separate; save.
  await page.click('button:has-text("🛏️ Rooms")');
  await page.click('button:has-text("Auto-allocate")');
  await expect(page.locator('#rbFree')).toContainText('Everyone has a room');
  await expect(page.locator('#rbRooms [data-room]')).toHaveCount(2);
  await expect(page.locator('#rbWarn')).toBeEmpty();
  await page.click('button:has-text("Save rooms")');
  await expect(page.locator('#toast')).toContainText('Rooms saved');
  await page.locator('#bkTable tbody tr', { hasText: 'HUSBAND' }).click();
  await expect(page.locator('#modal')).toContainText('R01');
  await page.click('#modal .mh button:has-text("✕")');
  // Trip day: headcount, emergency info, check one in.
  await page.click('button:has-text("📱 Trip day")');
  await expect(page.locator('#tdCount')).toHaveText('0 / 3 checked in');
  await expect(page.locator('#tdBody')).toContainText('🩸 O+');
  await expect(page.locator('#tdBody')).toContainText('Diabetic');
  await page.locator('#tdBody tr', { hasText: 'HUSBAND' }).locator('input[type=checkbox]').check();
  await expect(page.locator('#tdCount')).toHaveText('1 / 3 checked in');
  await page.locator('#tdBody label:has-text("Missing only") input').check();
  await expect(page.locator('#tdBody tbody tr')).toHaveCount(2);
  await page.click('#modal button:has-text("Done")');
  // Visas: submit two as a batch.
  await page.click('#tabs >> text=🛂 Visas');
  const boxes = page.locator('[data-vsel]');
  await boxes.nth(0).check(); await boxes.nth(1).check();
  await expect(page.locator('#vBulk')).toContainText('2 selected');
  const answers = ['B-TEST-1', 'Route Map'];
  page.on('dialog', dd => dd.accept(answers.shift()));
  await page.click('button:has-text("Submit as batch")');
  await expect(page.locator('#app tbody tr')).toHaveCount(2);
  await expect(page.locator('#app tbody tr').first()).toContainText('📦 B-TEST-1');
  await expect(page.locator('#app tbody tr').first()).toContainText('Route Map');
  await expect(page.locator('#app tbody tr').first()).toContainText('Submitted');
  page.removeAllListeners('dialog');
  // Cash-up: expected cash 500, counted 480 → short.
  await page.click('#tabs >> text=💳 Payments');
  await expect(page.locator('#cashup')).toContainText('QAR 500');
  await page.locator('#cashup [data-cu="Cash"]').fill('480');
  await page.locator('#cuNote').fill('20 short');
  await page.click('button:has-text("Sign off the day")');
  await expect(page.locator('#cashup')).toContainText('Cash short QAR 20');
  // Insights: trip compared, staff row.
  await page.click('#tabs >> text=📈 Insights');
  await expect(page.locator('#insTrips')).toContainText('3/');
  await expect(page.locator('#insStaff')).toContainText('boss@x.com');
});

test('Connected: dashboard alerts open the trip, new exports, visa batch posts a Finance supplier bill', async ({ page }) => {
  await backend(page, { umrah_ops_enabled: 'Yes', umrah_finance_enabled: 'Yes' });
  await page.goto(UO, { waitUntil: 'domcontentloaded' });
  // A trip in 5 days with a child travelling alone and nobody in a room.
  const soon = await page.evaluate(() => addDays(today(), 5));
  await page.click('text=🚌 Departures');
  await page.click('button:has-text("+ New departure")');
  await page.locator('#depF [name=depart_date]').fill(soon);
  await page.locator('#depF [name=rate_adult]').fill('650');
  await page.locator('#depF [name=visa_rate]').fill('450');
  await page.locator('#depF [name=visa_cost]').fill('300').catch(() => {});
  await page.click('#modal button:has-text("Save")');
  await expect(page.locator('#app')).toContainText('free of');
  await quickBooking(page, [{ full_name: 'CHILD ONLY', pax_type: 'child' }, { full_name: 'SECOND CHILD', pax_type: 'child' }]);
  await page.click('#modal .mh button:has-text("✕")');
  // New exports are offered.
  await expect(page.locator('#expKind option[value=emergency]')).toHaveCount(1);
  await expect(page.locator('#expKind option[value=documents]')).toHaveCount(1);
  // Dashboard: needs-attention items link to the trip.
  await page.click('#tabs >> text=📊 Dashboard');
  await expect(page.locator('#plusAlerts')).toContainText('minor(s) with no adult');
  await page.locator('#plusAlerts a.xl', { hasText: 'without a room' }).click();
  await expect(page.locator('#bkTable')).toContainText('CHILD ONLY');
  // Finance supplier, then a visa batch to that supplier → offer to post the bill.
  await page.evaluate(async () => api('POST', '/umrah-ops/fin/suppliers', { name: 'Route Map', type: 'visa' }));
  await page.click('#tabs >> text=🛂 Visas');
  await page.locator('[data-vsel]').nth(0).check(); await page.locator('[data-vsel]').nth(1).check();
  const answers = ['B-FIN-1', 'Route Map'];
  let confirmText = '';
  page.on('dialog', dd => { if (dd.type() === 'confirm') { confirmText = dd.message(); dd.accept(); } else dd.accept(answers.shift()); });
  await page.click('button:has-text("Submit as batch")');
  await expect(page.locator('#toast')).toContainText('Bill posted to Route Map');
  expect(confirmText).toContain('for batch B-FIN-1');
  const sup = await page.evaluate(async () => (await api('GET', '/umrah-ops/fin/suppliers')).suppliers.find(s => s.name === 'Route Map'));
  expect(sup.bills).toBeGreaterThan(0);
  page.removeAllListeners('dialog');
});

test('Visa application: read passport into the form, read the visa copy on upload, add the customer to a trip', async ({ page }) => {
  await backend(page, { umrah_ops_enabled: 'Yes', umrah_pro_enabled: 'Yes' });
  await page.goto(UO, { waitUntil: 'domcontentloaded' });
  const later = await page.evaluate(() => addDays(today(), 30));
  await page.click('text=🚌 Departures');
  await page.click('button:has-text("+ New departure")');
  await page.locator('#depF [name=depart_date]').fill(later);
  await page.locator('#depF [name=rate_adult]').fill('650');
  await page.click('#modal button:has-text("Save")');
  await expect(page.locator('#app')).toContainText('free of');
  await page.click('#tabs >> text=🛂 Visas');
  await page.click('button:has-text("+ New visa application")');
  await page.locator('#vF [name=phone]').fill('55509999');
  await page.locator('#vF [name=price]').fill('450');
  // Read the passport: the fake reader returns the ICAO specimen.
  await page.locator('.vapp').first().locator('input[type=file]').setInputFiles({ name: 'p.jpg', mimeType: 'image/jpeg', buffer: Buffer.from([1, 2, 3]) });
  await expect(page.locator('.vapp').first().locator('[name=full_name]')).toHaveValue('ANNA MARIA ERIKSSON');
  await expect(page.locator('.vapp').first().locator('[name=passport_no]')).toHaveValue(/L898902C/);
  await expect(page.locator('.vapp .vscan').first()).toContainText(/verified|check/);
  // A second applicant on the same mobile (typed by hand).
  await page.click('button:has-text("+ Applicant")');
  await page.locator('.vapp').nth(1).locator('[name=full_name]').fill('HUSBAND ERIKSON');
  await page.locator('.vapp').nth(1).locator('[name=passport_no]').fill('Z1234567');
  await page.click('#modal button:has-text("Create")');
  await expect(page.locator('#app tbody tr')).toHaveCount(2);
  // Upload the visa copy → it is read straight away.
  await page.locator('#app tbody tr', { hasText: 'ANNA MARIA ERIKSSON' }).locator('button:has-text("Open")').click();
  await page.locator('#modal input[type=file]').setInputFiles({ name: 'visa.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4') });
  await expect(page.locator('#vdErr')).not.toBeEmpty();
  // Add to a trip, with the husband travelling too.
  await page.click('#modal button:has-text("Add to a trip")');
  await expect(page.locator('#ttF')).toContainText('HUSBAND ERIKSON');
  await expect(page.locator('#ttSum')).toContainText('2 × QAR 650');
  await page.locator('#ttF [name=discount]').fill('100');
  await expect(page.locator('#ttSum')).toContainText('QAR 1,200');
  await page.click('#ttGo');
  await expect(page.locator('#modal .mh h3')).toContainText('UB-000001');
  await expect(page.locator('#modal')).toContainText('🛂 visas');
  await expect(page.locator('#modal')).toContainText('QAR 1,200');   // no second visa charge
  await expect(page.locator('#modal')).toContainText('HUSBAND ERIKSON');
  // The visa list shows the trip booking, and it links back.
  await page.click('#modal .mh button:has-text("✕")');
  await page.click('#tabs >> text=🛂 Visas');
  await expect(page.locator('#app h2')).toHaveText('Visa applications');
  await expect(page.locator('#app tbody tr', { hasText: 'ANNA MARIA ERIKSSON' })).toContainText('🚌 UB-000001');
  await page.locator('#app tbody tr', { hasText: 'ANNA MARIA ERIKSSON' }).locator('button:has-text("Open")').click();
  await expect(page.locator('#modal')).toContainText('On trip');
  await expect(page.locator('#modal button:has-text("Add to a trip")')).toHaveCount(0);
});

test('Letterheads: two companies with logos; staff choose one when printing a receipt or confirmation', async ({ page }) => {
  await backend(page, { umrah_ops_enabled: 'Yes' });
  await page.goto(UO, { waitUntil: 'domcontentloaded' });
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
  await page.click('#tabs >> text=⚙️ Settings');
  await expect(page.locator('#lhCard')).toContainText('No letterheads yet');
  for (const [i, name, addr] of [[0, 'Al Qswaa Global Tours', 'Bldg 12, Doha'], [1, 'Al Manaseek Hajj & Umrah', 'Street 5, Al Sadd']]) {
    await page.click('#lhCard button:has-text("+ Add company")');
    const c = page.locator(`#lhCard [data-lhi="${i}"]`);
    await c.locator('[data-k=name]').fill(name);
    await c.locator('[data-k=address]').fill(addr);
    await c.locator('[data-k=phone]').fill('+974 4000 000' + i);
    await c.locator('input[type=file][accept="image/png,image/jpeg,image/webp"]').setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: png });
    await expect(c.locator('img[alt="logo"]')).toHaveCount(1);
  }
  await page.locator('#lhCard [data-lhi="1"] [name=lhDefault]').check();
  await page.click('button:has-text("Save letterheads")');
  await expect(page.locator('#toast')).toContainText('Letterheads saved');
  // A booking with a payment → the receipt asks which company.
  await newDeparture(page);
  await quickBooking(page, [{ full_name: 'JAFAR SATHIK' }]);
  await page.click('#modal button:has-text("+ Take payment")');
  await page.locator('#payF [name=amount]').fill('500');
  await page.locator('#payF [name=method]').selectOption({ index: 0 });
  await page.click('#modal button:has-text("Save & print receipt")');
  await expect(page.locator('#lhPick button[data-lh]').first()).toContainText('Al Manaseek'); // default first
  let pop = page.waitForEvent('popup');
  await page.click('#lhPick button:has-text("Al Qswaa Global Tours")');
  let doc = await pop;
  await expect(doc.locator('h1')).toHaveText('Al Qswaa Global Tours');
  await expect(doc.locator('body')).toContainText('Bldg 12, Doha');
  await expect(doc.locator('.hd img')).toHaveCount(1);
  await expect(doc.locator('body')).toContainText('Receipt RC-');
  await doc.close();
  // Booking confirmation, this time from Al Manaseek.
  await page.click('#modal button:has-text("Confirmation")');
  pop = page.waitForEvent('popup');
  await page.click('#lhPick button:has-text("Al Manaseek")');
  doc = await pop;
  await expect(doc.locator('h1')).toHaveText('Al Manaseek Hajj & Umrah');
  await expect(doc.locator('body')).toContainText('Street 5, Al Sadd');
  await expect(doc.locator('body')).toContainText('Booking confirmation UB-000001');
  await doc.close();
});

test('Accounting link: switch on from Payments, entries and balances appear, sync updates them', async ({ page }) => {
  await backend(page, { umrah_ops_enabled: 'Yes' });
  await page.goto(UO, { waitUntil: 'domcontentloaded' });
  await newDeparture(page);   // departed 10 days ago → revenue recognised
  await quickBooking(page, [{ full_name: 'BOOKS TEST' }]);
  await page.click('#modal button:has-text("+ Take payment")');
  await page.locator('#payF [name=amount]').fill('1100');
  await page.locator('#payF [name=method]').selectOption('Cash');
  const pop = page.waitForEvent('popup'); await page.click('#modal button:has-text("Save & print receipt")'); await (await pop).close();
  await page.click('#modal .mh button:has-text("✕")');
  await page.click('#tabs >> text=💳 Payments');
  await expect(page.locator('#accLink')).toContainText('Off');
  await page.locator('#accOn').check();
  await page.click('#accLink button:has-text("Save")');
  await expect(page.locator('#toast')).toContainText('Linked');
  await expect(page.locator('#accLink')).toContainText('On');
  await expect(page.locator('#accLink')).toContainText('Tour package revenue');
  await expect(page.locator('#accLink')).toContainText('Visa revenue');
  await expect(page.locator('#accLink')).toContainText('Umrah trip sale');
  await page.click('#accLink button:has-text("Sync now")');
  await expect(page.locator('#toast')).toContainText('Books updated');
});

test('Single currency: the CRM deal currency drives Umrah Ops screens and settings', async ({ page }) => {
  await backend(page, { umrah_ops_enabled: 'Yes', deal_currency: 'SAR' });
  await page.goto(UO, { waitUntil: 'domcontentloaded' });
  await newDeparture(page);
  await expect(page.locator('#app')).toContainText('SAR 650');
  await expect(page.locator('#app')).not.toContainText('QAR');
  await page.click('#tabs >> text=⚙️ Settings');
  await expect(page.locator('#setF [name=currency]')).toHaveValue('SAR');
  await expect(page.locator('#setF')).toContainText('From CRM Settings → Deal currency');
});

test('Trip P&L from the books: Insights table, drill-down, trip card', async ({ page }) => {
  await backend(page, { umrah_ops_enabled: 'Yes' });
  await page.goto(UO, { waitUntil: 'domcontentloaded' });
  await newDeparture(page);   // departed 10 days ago: 650 package + 450 visa
  await quickBooking(page, [{ full_name: 'PL TEST' }]);
  await page.click('#modal .mh button:has-text("✕")');
  await page.click('#tabs >> text=📈 Insights');
  await expect(page.locator('#insTripPl')).toContainText('Switch on the accounting link');
  await page.click('#tabs >> text=💳 Payments');
  await page.locator('#accOn').check();
  await page.click('#accLink button:has-text("Save")');
  await expect(page.locator('#toast')).toContainText('Linked');
  await page.click('#tabs >> text=📈 Insights');
  const row = page.locator('#insTripPl tbody tr').first();
  await expect(row).toContainText('QAR 1,100');      // revenue
  await expect(row).toContainText('100%');           // no costs yet
  await row.click();
  await expect(page.locator('#tplBody')).toContainText('4300 · Tour Package Revenue');
  await expect(page.locator('#tplBody')).toContainText('4310 · Visa Service Revenue');
  await expect(page.locator('#tplBody')).toContainText('Umrah trip sale');
  await page.click('#modal button:has-text("Open the trip")');
  await expect(page.locator('#tripPl')).toContainText('QAR 1,100');
});

// A tiny zip writer (deflate) for test documents, and a one-page PDF with a coloured header band.
function zipFiles(files) {
  const parts = [], central = []; let off = 0;
  for (const [name, text] of Object.entries(files)) {
    const nm = Buffer.from(name), raw = Buffer.from(text), data = zlib.deflateRawSync(raw), crc = zlib.crc32(raw);
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(8, 8); h.writeUInt32LE(crc, 14); h.writeUInt32LE(data.length, 18); h.writeUInt32LE(raw.length, 22); h.writeUInt16LE(nm.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(8, 10); c.writeUInt32LE(crc, 16); c.writeUInt32LE(data.length, 20); c.writeUInt32LE(raw.length, 24); c.writeUInt16LE(nm.length, 28); c.writeUInt32LE(off, 42);
    parts.push(h, nm, data); central.push(c, nm); off += 30 + nm.length + data.length;
  }
  const cd = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...parts, cd, end]);
}
function samplePdf() {
  const stream = '0 0.4 0.3 rg 0 742 595 100 re f BT /F1 24 Tf 1 1 1 rg 40 790 Td (AL QSWAA GLOBAL TOURS) Tj ET';
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  let pdf = '%PDF-1.4\n'; const offs = [];
  objs.forEach((o, i) => { offs.push(pdf.length); pdf += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const x = pdf.length; pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF`;
  return Buffer.from(pdf, 'latin1');
}
function sampleDocx() {
  return zipFiles({
    '[Content_Types].xml': '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    '_rels/.rels': '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    'word/document.xml': '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:rPr><w:b/><w:sz w:val="48"/></w:rPr><w:t>AL MANASEEK HAJJ &amp; UMRAH</w:t></w:r></w:p><w:p><w:r><w:t>Street 5, Al Sadd, Doha</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="720" w:right="720" w:bottom="720" w:left="720"/></w:sectPr></w:body></w:document>',
  });
}

test('Letterhead design: upload an image design, set margins, documents print on it', async ({ page }) => {
  await backend(page, { umrah_ops_enabled: 'Yes' });
  await page.goto(UO, { waitUntil: 'domcontentloaded' });
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
  await page.click('#tabs >> text=⚙️ Settings');
  await page.click('#lhCard button:has-text("+ Add company")');
  const c = page.locator('#lhCard [data-lhi="0"]');
  await c.locator('[data-k=name]').fill('Al Qswaa Global Tours');
  await c.locator('input[type=file][accept*="docx"]').setInputFiles({ name: 'design.png', mimeType: 'image/png', buffer: png });
  await expect(page.locator('#toast')).toContainText('press Save letterheads');
  await expect(c.locator('img[alt="letterhead design"]')).toHaveCount(1);
  await c.locator('[data-k=mt]').fill('60');
  await page.click('button:has-text("Save letterheads")');
  await expect(page.locator('#toast')).toContainText('Letterheads saved');
  // A receipt prints on the design with 60 mm kept free at the top.
  await newDeparture(page);
  await quickBooking(page, [{ full_name: 'DESIGN TEST' }]);
  await page.click('#modal button:has-text("+ Take payment")');
  await page.locator('#payF [name=amount]').fill('100');
  await page.locator('#payF [name=method]').selectOption({ index: 0 });
  const pop = page.waitForEvent('popup');
  await page.click('#modal button:has-text("Save & print receipt")');
  const doc = await pop;
  await expect(doc.locator('img.lhbg')).toHaveAttribute('src', /^data:image\/jpeg;base64,/);
  await expect(doc.locator('table.lhwrap thead div')).toHaveAttribute('style', /height:60mm/);
  await expect(doc.locator('body')).toContainText('Receipt RC-');
  await expect(doc.locator('h1')).toHaveCount(0);   // the name / logo header is not printed over the design
  await doc.close();
});

test('Letterhead design: a PDF and a Word (.docx) letterhead are converted to the page design', async ({ page }) => {
  const libs = process.env.UMRAH_LIB_DIR;
  test.skip(!libs || !fs.existsSync(libs), 'set UMRAH_LIB_DIR to a folder with pdfjs-dist, docx-preview, jszip and html2canvas installed');
  const map = { 'pdfjs-dist@3.11.174/build/pdf.min.js': 'pdfjs-dist/build/pdf.min.js', 'pdfjs-dist@3.11.174/build/pdf.worker.min.js': 'pdfjs-dist/build/pdf.worker.min.js',
    'jszip@3.10.1/dist/jszip.min.js': 'jszip/dist/jszip.min.js', 'docx-preview@0.3.2/dist/docx-preview.min.js': 'docx-preview/dist/docx-preview.min.js', 'html2canvas@1.4.1/dist/html2canvas.min.js': 'html2canvas/dist/html2canvas.min.js' };
  await backend(page, { umrah_ops_enabled: 'Yes' });
  await page.route('https://cdn.jsdelivr.net/npm/**', route => { const k = Object.keys(map).find(k => route.request().url().endsWith(k));
    return k ? route.fulfill({ contentType: 'application/javascript', body: fs.readFileSync(path.join(libs, 'node_modules', map[k])) }) : route.abort(); });
  await page.goto(UO, { waitUntil: 'domcontentloaded' });
  await page.click('#tabs >> text=⚙️ Settings');
  for (const [i, name, file] of [[0, 'Al Qswaa', { name: 'qswaa.pdf', mimeType: 'application/pdf', buffer: samplePdf() }], [1, 'Al Manaseek', { name: 'manaseek.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer: sampleDocx() }]]) {
    await page.click('#lhCard button:has-text("+ Add company")');
    const c = page.locator(`#lhCard [data-lhi="${i}"]`);
    await c.locator('[data-k=name]').fill(name);
    await c.locator('input[type=file][accept*="docx"]').setInputFiles(file);
    await expect(c.locator('img[alt="letterhead design"]')).toHaveCount(1, { timeout: 15000 });
  }
  // The PDF's dark-green header band is in the image's top strip; the Word page is mostly white with dark text.
  const px = await page.evaluate(async () => {
    const at = async (url, x, y) => { const im = new Image(); im.src = url; await im.decode(); const cv = document.createElement('canvas'); cv.width = im.width; cv.height = im.height; const g = cv.getContext('2d'); g.drawImage(im, 0, 0); return [im.width, im.height, ...g.getImageData(x, y, 1, 1).data.slice(0, 3)]; };
    const ids = S.lh.list.map(x => x.id).concat(PL.lhEdit.list.map(x => x.id));
    const pages = Object.entries(S.lhPages);
    return { pdf: await at(pages[0][1], 600, 60), docxDark: await (async () => { const im = new Image(); im.src = pages[1][1]; await im.decode(); const cv = document.createElement('canvas'); cv.width = im.width; cv.height = im.height; const g = cv.getContext('2d'); g.drawImage(im, 0, 0);
      const d = g.getImageData(0, 0, im.width, 300).data; let dark = 0; for (let i = 0; i < d.length; i += 4) if (d[i] < 100 && d[i + 1] < 100 && d[i + 2] < 100) dark++; return [im.width, im.height, dark]; })() };
  });
  expect(px.pdf.slice(0, 2)).toEqual([1240, 1754]);
  expect(px.pdf[2]).toBeLessThan(40); expect(px.pdf[3]).toBeGreaterThan(70); // green band (0,102,77)
  expect(px.docxDark.slice(0, 2)).toEqual([1240, 1754]);
  expect(px.docxDark[2]).toBeGreaterThan(200); // the Word heading text was drawn
});

test('Travel kit: search result opens the booking, bulk bar on bookings, cancel can be undone', async ({ page }) => {
  await backend(page, { umrah_ops_enabled: 'Yes' });
  await page.addInitScript(() => { window.TK_UNDO_MS = 1500; });
  await page.goto(UO, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('html')).toHaveClass(/tk/);
  await newDeparture(page);
  await quickBooking(page, [{ full_name: 'KIT ONE' }]);
  await page.click('#modal .mh button:has-text("✕")');
  await quickBooking(page, [{ full_name: 'KIT TWO' }], '55502222');
  await page.click('#modal .mh button:has-text("✕")');
  // "Open this record" from the dashboard's Ctrl + K.
  const id = await page.evaluate(() => S.dep.bookings.find(b => b.main_name === 'KIT ONE').id);
  await page.click('#tabs >> text=🛂 Visas');
  await page.evaluate(id => window.postMessage({ type: 'tk:open', kind: 'booking', id, nonce: 'n1' }, '*'), id);
  await expect(page.locator('#modal .mh h3')).toContainText('UB-');
  await page.click('#modal .mh button:has-text("✕")');
  // Bulk bar: select both, export.
  await page.locator('#bkTable tbody tr').nth(0).locator('[data-fam]').check();
  await page.locator('#bkTable tbody tr').nth(1).locator('[data-fam]').check();
  await expect(page.locator('.tk-bulk')).toContainText('2 selected');
  const dl = page.waitForEvent('download');
  await page.click('.tk-bulk button:has-text("Export")');
  expect((await dl).suggestedFilename()).toMatch(/^bookings-.*\.csv$/);
  // Cancel, then Undo: nothing changes.
  await page.locator('#bkTable tbody tr', { hasText: 'KIT ONE' }).click();
  page.once('dialog', d => d.accept('changed mind'));
  await page.click('#modal button:has-text("Cancel booking")');
  await page.click('.tk-toast button:has-text("Undo")');
  await expect(page.locator('.tk-toast')).toContainText('Undone');
  await expect(page.locator('#modal')).toContainText('KIT ONE');      // the booking opens again, still confirmed
  await expect(page.locator('#modal')).not.toContainText('Cancelled');
});

test('Modules: Umrah Finance has its own switch, offered only once Umrah Ops is on', async ({ page }) => {
  const client = await backend(page);
  await page.goto(TA, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#taUfCard')).toContainText('Activate Umrah & Visa Ops first');
  await page.click('#taUoToggleBtn');
  await expect(page.locator('#taUfToggleBtn')).toHaveText('Activate Finance');
  await page.click('#taUfToggleBtn');
  await expect(page.locator('#taUfCard')).toContainText('Active');
  expect(client.umrah_finance_enabled).toBe('Yes');
});

test('Finance: agent with agreed rates → visas at 440 → invoice → payment → statement; reports render', async ({ page }) => {
  await backend(page, { umrah_ops_enabled: 'Yes', umrah_finance_enabled: 'Yes' });
  await page.goto(UO, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#tabs')).toContainText('B2B Agents');
  await page.click('text=🏢 B2B Agents');
  await page.click('button:has-text("+ New agent")');
  await page.locator('#agF [name=name]').fill('Gulf Travel');
  await page.locator('#agF [name=payment_terms_days]').fill('7');
  await page.locator('[data-rate="Saudi multiple entry"]').fill('440');
  await page.click('#modal button:has-text("Save")');
  await expect(page.locator('#app')).toContainText('AG0001');
  // Five visas for the agent from the Visa tab, priced by the agreed rate.
  await page.click('text=🛂 Visas');
  await page.click('button:has-text("+ New visa application")');
  await page.locator('#vF [name=visa_type]').selectOption('Saudi multiple entry');
  await page.locator('#vF [name=agent_id]').selectOption({ label: 'AG0001 · Gulf Travel' });
  for (let i = 0; i < 5; i++) {
    if (i) await page.click('button:has-text("+ Applicant")');
    await page.locator('.vapp').nth(i).locator('[name=full_name]').fill('Applicant ' + i);
  }
  await page.click('#modal button:has-text("Create")');
  await expect(page.locator('#app tbody tr')).toHaveCount(5);
  await expect(page.locator('#app')).toContainText('Gulf Travel');
  // Invoice them from the agent page.
  await page.click('text=🏢 B2B Agents');
  await page.click('tr.click');
  await expect(page.locator('#app')).toContainText('Not yet invoiced (5)');
  let popup = page.waitForEvent('popup');
  await page.click('button:has-text("Create invoice from selected")');
  const inv = await popup;
  await expect(inv.locator('body')).toContainText('INV-00001');
  await expect(inv.locator('body')).toContainText('Qatari Riyals Two Thousand Two Hundred Only');
  await inv.close();
  await expect(page.locator('#app')).toContainText('Everything is invoiced');
  // Payment allocated to the invoice.
  await page.click('button:has-text("+ Receive payment")');
  await page.locator('#arF [name=amount]').fill('2000');
  await expect(page.locator('[data-alloc]')).toHaveValue('2000');
  await page.locator('#arF [name=method]').selectOption('Bank transfer');
  popup = page.waitForEvent('popup');
  await page.click('#modal button:has-text("Save & print receipt")');
  await (await popup).close();
  await expect(page.locator('#app')).toContainText('Partial');
  await page.click('button:has-text("📄 Statement")');
  await expect(page.locator('#soaOut')).toContainText('Closing balance: QAR 200');
  await page.click('#modal .mh button');
  // Reports and suppliers open.
  await page.click('text=📈 Reports');
  await expect(page.locator('#app')).toContainText('Daily sales');
  await page.locator('#app select').first().selectOption('ageing');
  await expect(page.locator('#app')).toContainText('Gulf Travel');
  await page.click('text=🏭 Suppliers & Hamla');
  await expect(page.locator('#app')).toContainText('Hamla settlement');
});

test('Settings → Modules & Tabs: Umrah & Visa Ops and Umrah Finance rows under Travel Agency', async ({ page }) => {
  const client = await backend(page);
  await page.goto('file://' + path.resolve(__dirname, '../dashboard.html'), { waitUntil: 'domcontentloaded' });
  await page.evaluate(rec => {
    document.getElementById('app').classList.add('show');
    document.getElementById('gate')?.style.setProperty('display', 'none');
    // @ts-ignore
    clientId = 7; sessionToken = 'boss@x.com'; clientRecord = rec;
    // @ts-ignore
    try { navigate('modules'); } catch (e) {}
    // @ts-ignore
    initTaSettings();
  }, { ...client });
  await expect(page.locator('#taUoRow')).toBeVisible();
  await expect(page.locator('#taUfRow')).toBeHidden();               // Finance waits for Umrah Ops
  await expect(page.locator('#uoStatusBadge')).toHaveText('— Inactive');
  await page.locator('#cfgUoEnabled').selectOption('Yes');
  await page.click('#saveUoEnabled');
  await expect(page.locator('#uoStatusBadge')).toHaveText('✓ Active');
  await expect(page.locator('#taUfRow')).toBeVisible();
  await page.locator('#cfgUfEnabled').selectOption('Yes');
  await page.click('#saveUfEnabled');
  await expect(page.locator('#ufStatusBadge')).toHaveText('✓ Active');
  expect([client.umrah_ops_enabled, client.umrah_finance_enabled]).toEqual(['Yes', 'Yes']);
  // Turning Umrah Ops off turns Finance off and hides its row.
  await page.locator('#cfgUoEnabled').selectOption('No');
  await page.click('#saveUoEnabled');
  await expect(page.locator('#taUfRow')).toBeHidden();
  expect(client.umrah_finance_enabled).toBe('No');
});

test('⚙️ Travel Settings → 🕌 Umrah Modules switches both modules', async ({ page }) => {
  const client = await backend(page);
  await page.route('**/live-travel/bootstrap', route => route.fulfill({ json: { suppliers: [], searches: [], quotes: [], bookings: [], service_requests: [], wallet: [], wallet_entries: [], agents: [], commissions: [], currency_settings: { default_currency: 'QAR' }, supported_currencies: [], fx: { rates: [] } } }));
  await page.goto('file://' + path.resolve(__dirname, '../live-travel-agency.html') + '?client=7&token=boss@x.com');
  await page.getByRole('button', { name: '⚙️ Travel Settings' }).click();
  await page.getByRole('button', { name: '🕌 Umrah Modules' }).click();
  await expect(page.locator('#ufOn')).toBeDisabled();
  await page.selectOption('#uoOn', '1');
  await expect(page.locator('#ufOn')).toBeEnabled();
  await page.selectOption('#ufOn', '1');
  await page.click('#uoSave');
  await expect(page.locator('#uoMsg')).toContainText('Umrah & Visa Ops on, Finance on');
  expect([client.umrah_ops_enabled, client.umrah_finance_enabled]).toEqual(['Yes', 'Yes']);
});

test('Pro tools: switch, passport reading into the booking form, seat map, alerts and analytics', async ({ page }) => {
  const client = await backend(page, { umrah_ops_enabled: 'Yes', umrah_pro_enabled: 'Yes' });
  client.GEMINI = true;
  await page.goto(UO, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#tabs')).toContainText('Pro tools');
  await page.click('text=🚌 Departures');
  await page.click('button:has-text("+ New departure")');
  await page.locator('#depF [name=depart_date]').fill(new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10)); // within the 14-day alert window
  await page.locator('#depF [name=rate_adult]').fill('850');
  await page.click('#modal button:has-text("Save")');
  await expect(page.locator('#app')).toContainText('💺 Seat map');
  // Read a passport photo into traveller 1 (MRZ check digits pass for the specimen).
  await page.click('button:has-text("+ New booking")');
  await page.locator('#pxList .px[data-i="0"] input[type=file]').setInputFiles({ name: 'p.jpg', mimeType: 'image/jpeg', buffer: Buffer.from([1, 2, 3]) });
  await expect(page.locator('#pxList [data-k=passport_no]')).toHaveValue('L898902C3');
  await expect(page.locator('#pxList [data-k=full_name]')).toHaveValue('ANNA MARIA ERIKSSON');
  await expect(page.locator('#pxList')).toContainText('Verified from the passport');
  await page.locator('#bkHead [name=wa_consent]').check();
  await page.click('#bkSave');
  await expect(page.locator('#modal')).toContainText('UB-000001');
  await page.click('#modal .mh button:has-text("✕")');
  // Seat map: auto-seat and save.
  await page.click('button:has-text("💺 Seat map")');
  await expect(page.locator('#modal')).toContainText('Not seated (1)');
  await page.click('button:has-text("Auto-seat families together")');
  await expect(page.locator('#modal')).toContainText('Everyone has a seat');
  await page.click('button:has-text("Save seats")');
  await expect(page.locator('#modal')).toBeHidden();
  // Alerts on the dashboard and the analytics page.
  await page.click('text=📊 Dashboard');
  await expect(page.locator('#app')).toContainText('Needs attention');
  await page.click('text=📈 Analytics');
  await expect(page.locator('#app')).toContainText('Occupancy by departure');
  await page.click('text=🧰 Pro tools');
  await expect(page.locator('#app')).toContainText('Automated WhatsApp messages');
});

test('Modules: Umrah Pro tools has its own switch', async ({ page }) => {
  const client = await backend(page, { umrah_ops_enabled: 'Yes' });
  await page.goto(TA, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#taUpToggleBtn')).toHaveText('Activate Pro tools');
  await page.click('#taUpToggleBtn');
  await expect(page.locator('#taUpCard')).toContainText('Active');
  expect(client.umrah_pro_enabled).toBe('Yes');
});
