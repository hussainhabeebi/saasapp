// Scallops (frontend/scallops.html + scallops.js): the enquiry & quotation skin for a destination /
// tour operator (custom_dashboard 'scallops'). Telecallers capture a call step by step; quotation
// requests go to the Quotation Team's own section. Every request is mocked.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pageUrl = 'file://' + path.resolve(__dirname, '../scallops.html');
const WORKER = 'https://leadvyne-api-proxy.leadvyne.workers.dev';
const OWNER = 'owner@scallops.example';
const TC = 'tele@scallops.example';
const QT = 'quote@scallops.example';
const now = new Date().toISOString();
const today = (() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; })();

function client(extra = {}) {
  return {
    Id: 9, client_name: 'Scallops Holidays', industry: 'travel', authentik_email: OWNER,
    team_emails: `${TC},${QT}`, team_names: JSON.stringify({ [TC]: 'Riya Tele', [QT]: 'Arun Quotes' }),
    team_permissions: '{}', custom_dashboard: 'scallops',
    scallops_config: JSON.stringify({ roles: { [TC]: 'tc', [QT]: 'qt' } }), ...extra,
  };
}
const quoteEnq = (extra = {}) => ({ id: 'q1', seq: 1, createdAt: now, createdBy: TC, source: 'Phone Call', kind: 'quotation', asks: [], shared: [],
  adults: 2, children: 0, islands: ['Agatti'], resort: '3 Star', travelDate: '2026-12-20', nights: 3, rooms: 1, meal: 'Full Board (AP)', extras: [],
  status: 'pending', submittedAt: now, submittedBy: TC, qAssignee: '', remarks: [], statusLog: [{ at: now, by: TC, from: '', to: 'pending' }], ...extra });
const LEADS = () => [
  { Id: 25, Name: 'Anita Sharma', Phone: '919876543210', Owner: TC, Date: now, Stage: 'new',
    ScCustomer: JSON.stringify({ type: 'B2B', agency: 'Travel World', source: 'Phone Call', email: 'anita@example.com' }),
    ScEnquiries: JSON.stringify([quoteEnq()]) },
  { Id: 26, Name: 'Riya Mehta', Phone: '919800000026', Owner: TC, Date: now, Stage: 'new',
    ScCustomer: JSON.stringify({ type: 'B2B', agency: 'Sky Travels', source: 'WhatsApp' }),
    ScEnquiries: JSON.stringify([quoteEnq({ id: 'q2', islands: ['Bangaram'], nights: 4, adults: 4, status: 'in_progress', qAssignee: QT })]) },
  { Id: 27, Name: 'Walk-in WhatsApp', Phone: '919800000027', Owner: '', Date: now, Stage: 'new', CreatedVia: 'whatsapp' },
];
const COLS = ['Id', 'Name', 'Phone', 'Owner', 'SharedWith', 'InboxId', 'Date', 'Stage', 'Destination', 'CreatedVia', 'ScEnquiries', 'ScCustomer', 'ScAudit', 'UpdatedAt', 'ServiceCategory'];

async function boot(page, { me = OWNER, clientExtra = {}, hash = '', docsReply = { json: {} }, shareDown = false, leadsPatch = null, missingOnSend = false } = {}) {
  const calls = [];
  const leads = LEADS();
  if (leadsPatch) leadsPatch(leads);
  const cols = new Set(COLS);
  const clientState = client(clientExtra);
  const taState = { packages: 2, itineraries: 0 };
  const emailState = { n: 0, missingOnSend };
  await page.addInitScript(({ me }) => { localStorage.setItem('lv_session', 't'); localStorage.setItem('lv_me_email', me); }, { me });
  await page.route('**/*', async (route) => {
    const req = route.request(); const url = req.url(); const m = req.method();
    if (url.startsWith('file://')) return route.continue();
    if (!url.startsWith(WORKER)) return route.abort();
    const p = url.slice(WORKER.length);
    let body = null; try { body = req.postData() ? JSON.parse(req.postData()) : null; } catch (e) { body = null; }
    calls.push({ m, p, body, raw: p.startsWith('/lead-docs/send') || p.startsWith('/lead-docs/enq-upload') ? req.postDataBuffer()?.toString('latin1') : undefined });
    if (p === '/lead-docs/packages') return route.fulfill({ json: { ta: taState, packages: [
      ...(JSON.parse(clientState.scallops_config).resources || []).filter(r => r.kind === 'package').map(r => ({ id: 'c:' + r.id, name: r.name, nights: r.nights || 0, price: r.price || 0, destination: r.dest || '', currency: 'INR', brochure: true, pdf_url: r.url, cat: true })),
      { id: '7', name: 'Agatti Island 3N', nights: 3, price: 24000, currency: 'INR', brochure: true },
      { id: '8', name: 'Bangaram Escape 4N', nights: 4, price: 0, currency: 'INR', brochure: false }],
      email: { ready: true, from: 'sales@scallops.example' } } });
    if (p === '/lead-docs/send') return route.fulfill(docsReply);
    if (p === '/lead-docs/email') {
      const items = (body.items || []).map(it => it.t === 'file' && /0{32}/.test(it.key) ? { kind: 'file', name: it.name, ok: false, error: 'This file was deleted from storage.' }
        : { kind: it.t, ok: true, size: 120000, type: 'pdf', name: it.t === 'file' ? it.name : it.t === 'pkg' ? 'Agatti-Island-3N-Brochure.pdf' : it.t === 'quote' ? `Quotation-${it.quote.ref}.pdf` : 'Rate-Sheet.pdf' });
      if (body.mode === 'check') return route.fulfill({ json: { ok: true, items, total: 0 } });
      if (emailState.missingOnSend) return route.fulfill({ status: 409, json: { error: `"${items[0].name}" — This file was deleted from storage. Remove it and try again.`, items: items.map((x, i) => i === 0 ? { ...x, ok: false, error: 'This file was deleted from storage.' } : x) } });
      if (body.mode === 'eml') return route.fulfill({ status: 200, headers: { 'Content-Type': 'message/rfc822', 'Content-Disposition': 'attachment; filename="Your-trip.eml"' }, body: 'X-Unsent: 1\r\nTo: ' + body.to + '\r\n\r\nhi' });
      return route.fulfill({ json: { ok: true, to: [body.to], cc: body.cc ? [body.cc] : [], files: items.map(x => x.name), total: items.length * 120000 } });
    }
    if (p === '/lead-docs/enq-upload') { emailState.n++; const name = (/filename="([^"]+)"/.exec(calls[calls.length - 1].raw || '') || [])[1] || 'doc.pdf';
      return route.fulfill({ json: { ok: true, file: { key: `scdocs/9/e/${String(emailState.n).repeat(32)}.pdf`, name, size: 52000, type: 'pdf' } } }); }
    if (p === '/lead-docs/enq-remove') return route.fulfill({ json: { ok: true } });
    if (p.startsWith('/lead-docs/enq-file')) return route.fulfill({ status: 200, headers: { 'Content-Type': 'application/pdf' }, body: '%PDF-1.4' });
    if (p === '/lead-docs/upload') { const raw = req.postDataBuffer()?.toString('latin1') || ''; const f = k => (new RegExp('name="' + k + '"\r\n\r\n([^\r]*)').exec(raw) || [])[1] || '';
      const n = (JSON.parse(clientState.scallops_config).resources || []).length + 1;
      const item = { id: 'u' + n, kind: f('kind') || 'package', name: f('name'), url: WORKER + '/lead-docs/file/scdocs/9/' + String(n).repeat(32).slice(0, 32) + '.pdf', file: true, size: 204800, by: me, at: now,
        ...(f('kind') === 'package' ? { price: Number(f('price')) || 0, nights: Number(f('nights')) || 0, dest: f('destination') } : {}), ...(f('package_id') ? { pkgId: f('package_id') } : {}) };
      const c = JSON.parse(clientState.scallops_config); c.resources = [...(c.resources || []), item]; clientState.scallops_config = JSON.stringify(c);
      return route.fulfill({ json: { ok: true, item, scallops_config: clientState.scallops_config } }); }
    if (p === '/lead-docs/update') { const c = JSON.parse(clientState.scallops_config); c.resources = c.resources.map(r => r.id === body.id ? { ...r, name: body.name, price: Number(body.price) || 0, nights: Number(body.nights) || 0, dest: body.destination } : r); clientState.scallops_config = JSON.stringify(c);
      return route.fulfill({ json: { ok: true, scallops_config: clientState.scallops_config } }); }
    if (p === '/lead-docs/ta-clear') { const n = taState[body.kind]; taState[body.kind] = 0; return route.fulfill({ json: { ok: true, deleted: n } }); }
    if (p === '/lead-docs/remove') { const c = JSON.parse(clientState.scallops_config); c.resources = (c.resources || []).filter(r => r.id !== body.id); clientState.scallops_config = JSON.stringify(c);
      return route.fulfill({ json: { ok: true, scallops_config: clientState.scallops_config } }); }
    if (p === '/session/me') return route.fulfill({ json: { client_id: '9', client: clientState, email: me } });
    if (p.startsWith('/travel-crm/numbers')) return route.fulfill({ json: { ok: true, numbers: [] } });
    if (p.startsWith('/channels/inbox-assignments')) return route.fulfill({ json: { ok: true, assignments: [] } });
    if (p.startsWith('/travel-insights/followups')) return route.fulfill({ json: { ok: true, followup: { id: 77 } } });
    if (p.startsWith('/leads-d1/status')) return route.fulfill({ json: { enabled: false } });
    if (p.startsWith('/nocodb/api/v2/meta/tables/')) {
      if (m === 'POST') { cols.add(body.title); return route.fulfill({ json: {} }); }
      return route.fulfill({ json: { columns: [...cols].map(title => ({ title })) } });
    }
    const one = /\/nocodb\/api\/v2\/tables\/[^/]+\/records\/(\d+)/.exec(p);
    if (one) return route.fulfill({ json: leads.find(l => String(l.Id) === one[1]) || {} });
    if (p.startsWith('/nocodb/api/v2/tables/')) {
      if (shareDown && (m === 'PATCH' || m === 'POST') && body && !Array.isArray(body) && 'SharedWith' in body) return route.fulfill({ status: 503, json: { error: "Sharing isn't available yet — please try again in a minute." } });
      if (m === 'PATCH' && Array.isArray(body)) { body.forEach(b => { const l = leads.find(x => x.Id === b.Id); if (l) Object.assign(l, b); }); return route.fulfill({ json: body.map(b => ({ Id: b.Id })) }); }
      if (m === 'PATCH') { const l = leads.find(x => x.Id === body.Id); if (l) Object.assign(l, body); return route.fulfill({ json: { Id: body.Id } }); }
      if (m === 'POST' && Array.isArray(body)) { const out = body.map((b, i) => { const row = { ...b, Id: 200 + leads.length + i }; return row; }); leads.push(...out); return route.fulfill({ json: out.map(r => ({ Id: r.Id })) }); }
      if (m === 'POST') { const row = { ...body, Id: 99 }; leads.push(row); return route.fulfill({ json: { Id: 99 } }); }
      return route.fulfill({ json: { list: leads, pageInfo: { isLastPage: true } } });
    }
    return route.fulfill({ status: 404, json: { error: 'not mocked' } });
  });
  await page.goto(pageUrl + hash);
  await expect(page.locator('#app')).toBeVisible();
  return { calls, leads, clientState };
}
const enqOf = (lead) => JSON.parse(lead.ScEnquiries);

test('telecaller: B2B rates + brochure are shared and saved — no quotation fields', async ({ page }) => {
  const { leads } = await boot(page, { me: TC });
  await expect(page.locator('#brand')).toContainText('Scallops');
  await expect(page.locator('#brand')).toContainText('Destination • Lakshadweep');
  // A telecaller has no Quotation Team section.
  await expect(page.locator('#sideNav [data-page="quotation"]')).toHaveCount(0);
  await expect(page.locator('#sideNav [data-page="queue"]')).toHaveCount(0);
  await page.click('#sideNav [data-page="newenq"]');
  // Step 1: the customer first.
  await page.click('#wiz [data-wnext]');
  await expect(page.locator('#wiz .field.err')).toHaveCount(4);   // type, phone, name, source
  await page.click('#wiz .chip[data-v="B2B"]');
  await page.fill('#wiz input[data-w="cust.phone"]', '+91 90000 11111');
  await page.fill('#wiz input[data-w="cust.name"]', 'Priya Nair');
  await page.fill('#wiz input[data-w="cust.agency"]', 'Dream Travels');
  await page.click('#wiz .chip[data-v="Phone Call"]');
  await page.fill('#wiz input[data-w="cust.email"]', 'priya@dream');
  await page.click('#wiz [data-wnext]');
  await expect(page.locator('#wiz .field.err input[data-w="cust.email"]')).toHaveCount(1);   // not a valid address
  await page.fill('#wiz input[data-w="cust.email"]', 'priya@dream.example');
  await expect(page.locator('#wiz')).toContainText('Telecaller: Riya Tele — you');
  await page.click('#wiz [data-wnext]');
  await expect(page.locator('.custbar')).toContainText('Dream Travels');
  await expect(page.locator('.custbar')).toContainText('priya@dream.example');
  // Step 2: enquiry type, then what they want.
  await page.click('#wiz [data-wnext]');
  await expect(page.locator('#wiz')).toContainText('Choose Package Enquiry or Basic Enquiry');
  await page.click('#wiz [data-cat="basic"]');
  await page.click('#wiz [data-ask="b2b_rates"]');
  await page.click('#wiz [data-ask="brochure"]');
  await page.click('#wiz [data-wnext]');
  // Step 3: share & status — none of the quotation fields.
  await expect(page.locator('#wiz')).toContainText('Resources & status');
  await expect(page.locator('#wiz')).not.toContainText('Preferred island');
  await expect(page.locator('#wiz')).not.toContainText('Meal plan');
  await page.click('#wiz [data-wsave]');
  await expect(page.locator('#wiz .done-box')).toContainText('saved');
  await expect(page.locator('#wiz .done-box')).toContainText('Telecaller: Riya Tele');
  const row = leads.find(l => l.Id === 99);
  expect(row.Owner).toBe(TC);
  expect(JSON.parse(row.ScCustomer)).toMatchObject({ type: 'B2B', agency: 'Dream Travels', source: 'Phone Call', email: 'priya@dream.example' });
  const e = enqOf(row)[0];
  expect(e).toMatchObject({ kind: 'info', cat: 'basic', status: 'shared', asks: ['b2b_rates', 'brochure'], shared: ['b2b_rates', 'brochure'] });
  expect(e.qAssignee).toBeUndefined();
});

test('telecaller: a quotation opens the travel fields and goes to the Quotation Team', async ({ page }) => {
  const { leads } = await boot(page, { me: TC });
  await page.click('#sideNav [data-page="newenq"]');
  await page.click('#wiz .chip[data-v="B2C"]');
  await expect(page.locator('#wiz input[data-w="cust.agency"]')).toHaveCount(0);   // agency only for B2B
  await page.fill('#wiz input[data-w="cust.phone"]', '9811122233');
  await page.fill('#wiz input[data-w="cust.name"]', 'John Dsouza');
  await page.click('#wiz .chip[data-v="WhatsApp"]');
  await page.click('#wiz [data-wnext]');
  await page.click('#wiz [data-cat="package"]');
  await page.click('#wiz [data-wnext]');
  await expect(page.locator('#wiz .field.err')).toContainText('Which package');
  await page.click('#wiz [data-pkg="7"]');
  await page.click('#wiz [data-wnext]');
  await expect(page.locator('#wiz')).toContainText('Travel requirements');
  await expect(page.locator('#wiz')).toContainText('Package: Agatti Island 3N · 3 nights · INR 24,000 per person');
  // Children's ages appear only when there are children.
  await expect(page.locator('#wiz input[data-w="req.childAges"]')).toHaveCount(0);
  await page.locator('#wiz input[data-w="req.children"]').locator('..').locator('[data-inc="1"]').click();
  await expect(page.locator('#wiz input[data-w="req.childAges"]')).toHaveCount(1);
  await page.fill('#wiz input[data-w="req.childAges"]', '6');
  await page.click('#wiz .chips[data-w="req.islands"] .chip[data-v="Kavaratti"]');
  await page.click('#wiz .chips[data-w="req.resort"] .chip[data-v="4 Star"]');
  await page.fill('#wiz input[data-w="req.travelDate"]', '2027-01-10');
  await page.locator('#wiz input[data-w="req.travelDate"]').dispatchEvent('change');
  await page.click('#wiz .chips[data-w="req.meal"] .chip[data-v="Half Board (MAP)"]');
  await expect(page.locator('#wiz')).toContainText('4 Days / 3 Nights');
  await page.click('#wiz [data-wnext]');
  await expect(page.locator('#wiz')).toContainText('Review & submit');
  await expect(page.locator('#wiz select[data-w="assignee"]')).toContainText('Arun Quotes');
  await page.click('#wiz [data-wsave]');                         // a quotation team member must be chosen
  await expect(page.locator('#wiz .field.err select[data-w="assignee"]')).toHaveCount(1);
  await page.selectOption('#wiz select[data-w="assignee"]', QT);
  await page.click('#wiz [data-wsave]');
  await expect(page.locator('#wiz')).toContainText('sent to the Quotation Team');
  const row = leads.find(l => l.Id === 99);
  const e = enqOf(row)[0];
  expect(e).toMatchObject({ kind: 'quotation', cat: 'package', pkgId: '7', pkgName: 'Agatti Island 3N', pkgPrice: 24000, status: 'pending', islands: ['Kavaratti'], resort: '4 Star', nights: 3, children: 1, childAges: '6', meal: 'Half Board (MAP)', qAssignee: QT, travelDate: '2027-01-10' });
  expect(row.SharedWith).toContain(QT);
  expect(row.ServiceCategory).toBe('Package');                 // the dashboard's lead category
  // The telecaller sees the status, read-only.
  await page.click('#sideNav [data-page="enquiries"]');
  await page.click('#enqBody tr:has-text("John Dsouza")');
  await expect(page.locator('#drawer')).toContainText('Quotation Pending');
  await expect(page.locator('#drawer')).toContainText('Updated by the Quotation Team');
  await expect(page.locator('#drawer [data-act="qupdate"]')).toHaveCount(0);
});

test('quotation team: lands on its section, updates the status and the sent date', async ({ page }) => {
  const { leads } = await boot(page, { me: QT });
  await expect(page.locator('#page-quotation')).toBeVisible();
  await expect(page.locator('#sideNav [data-page="newenq"]')).toHaveCount(0);
  await expect(page.locator('#qKpis')).toContainText('Quotation Pending');
  await expect(page.locator('#qBody tr')).toHaveCount(2);     // Anita (unassigned) + Riya (mine)
  await expect(page.locator('#qBody')).toContainText('Agatti • 3 Nights • 2 Pax');
  await page.click('#qBody tr:has-text("Anita Sharma") .view-btn');
  const d = page.locator('#qDetail');
  await expect(d).toContainText('Enquiry Details – #SCQ1025');
  await expect(d).toContainText('Travel World');
  await expect(d).toContainText('Quotation Team Actions');
  await d.locator('[data-act="takeme"]').click();
  await expect.poll(() => enqOf(leads[0])[0].qAssignee).toBe(QT);
  expect(enqOf(leads[0])[0].status).toBe('in_progress');
  await d.locator('[data-sent="yes"]').click();
  await d.locator('[data-f="qSentAt"]').fill(today);
  await d.locator('[data-f="qAmount"]').fill('42000');
  await d.locator('[data-f="remark"]').fill('Sent 2 resort options');
  await d.locator('[data-act="qupdate"]').click();
  await expect.poll(() => enqOf(leads[0])[0].status).toBe('sent');
  const e = enqOf(leads[0])[0];
  expect(e).toMatchObject({ qSentAt: today, qAmount: 42000 });
  expect(e.remarks.at(-1)).toMatchObject({ text: 'Sent 2 resort options', who: 'qt' });
  expect(e.followUp).toBeTruthy();                             // a follow-up is set once sent
  expect(leads[0].TravelStatus).toBe('quote_sent');            // mirrored for the full dashboard
  await expect(page.locator('#qBody tr:has-text("Anita Sharma")')).toContainText(today.split('-').reverse().join('-'));
});

test('quotation queue: pick up an unassigned request', async ({ page }) => {
  const { leads } = await boot(page, { me: QT, hash: '#queue' });
  await expect(page.locator('#qboard')).toContainText('Waiting to be picked up');
  await page.click('#qboard [data-qpick]');
  await expect.poll(() => enqOf(leads[0])[0].qAssignee).toBe(QT);
  expect(enqOf(leads[0])[0].status).toBe('in_progress');
});

test('admin: dashboard, WhatsApp leads to capture, team roles in settings', async ({ page }) => {
  const { calls } = await boot(page);
  await expect(page.locator('#dashKpis')).toContainText('Quotations requested');
  await expect(page.locator('#dashKpis')).toContainText('WhatsApp leads to capture');
  await page.click('#sideNav [data-page="enquiries"]');
  await page.click('#enqTypes [data-type="derived"]');
  await page.click('#enqBody tr:has-text("Walk-in WhatsApp")');
  await expect(page.locator('#drawer [data-act="capture"]')).toBeVisible();
  await page.click('#drawer [data-act="capture"]');
  await expect(page.locator('#wiz input[data-w="cust.name"]')).toHaveValue('Walk-in WhatsApp');
  await page.click('#sideNav [data-page="settings"]');
  await page.selectOption(`[data-role="${TC}"]`, 'both');
  await page.click('#btnSaveSettings');
  await expect.poll(() => calls.some(c => c.m === 'PATCH' && c.body?.scallops_config)).toBe(true);
  const saved = JSON.parse(calls.find(c => c.m === 'PATCH' && c.body?.scallops_config).body.scallops_config);
  expect(saved.roles[TC]).toBe('both');
  expect(saved.islands).toContain('Agatti');
});

test('admin: import leads from a CSV file — duplicates skipped, shared between telecallers', async ({ page }) => {
  const { leads } = await boot(page);
  await page.click('#sideNav [data-page="enquiries"]');
  await page.click('#btnImport');
  const csv = 'Name,Mobile No,Customer Type,Agency Name,Lead Source,Remarks\n'
    + 'Kiran P,9845012345,B2B,Blue Lagoon Tours,Website,"Wants rates, March"\n'
    + 'Anita again,+91 98765 43210,B2C,,,\n'          // already a customer (#25)
    + 'No phone,,B2C,,,\n'
    + 'Meera,9000000002,direct,,Referral,\n';
  await page.setInputFiles('#impFile', { name: 'leads.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await expect(page.locator('#impStep')).toContainText('2 new customers to import');
  await expect(page.locator('#impStep')).toContainText('1 already in your list');
  await expect(page.locator('#impStep select[data-map="phone"]')).toHaveValue('1');
  await page.selectOption('#impAssign', '__share');
  await page.click('#impGo');
  await expect(page.locator('#enqBody')).toContainText('Kiran P');
  const kiran = leads.find(l => l.Name === 'Kiran P');
  expect(kiran).toMatchObject({ Phone: '919845012345', CreatedVia: 'import', Owner: TC });
  expect(JSON.parse(kiran.ScCustomer)).toMatchObject({ type: 'B2B', agency: 'Blue Lagoon Tours', source: 'Website', note: 'Wants rates, March' });
  expect(kiran.ScEnquiries).toBeUndefined();                     // to capture: the telecaller calls first
  expect(JSON.parse(leads.find(l => l.Name === 'Meera').ScCustomer).type).toBe('B2C');
  expect(leads.filter(l => l.CreatedVia === 'import')).toHaveLength(2);
});

test('admin: tick customers and assign them to a telecaller; reassign one from its details', async ({ page }) => {
  const { leads, calls } = await boot(page);
  await page.click('#sideNav [data-page="enquiries"]');
  await page.click('#enqTypes [data-type="derived"]');
  await expect(page.locator('#bulkBar')).toBeHidden();
  await page.check('#enqBody [data-ck="27"]');
  await expect(page.locator('#bulkBar')).toContainText('1 customer selected');
  await expect(page.locator('#drawer')).not.toHaveClass(/show/);   // ticking does not open it
  await page.selectOption('#bulkWho', TC);
  page.once('dialog', d => d.accept());
  await page.click('#bulkGo');
  await expect.poll(() => leads.find(l => l.Id === 27).Owner).toBe(TC);
  expect(calls.some(c => c.m === 'PATCH' && Array.isArray(c.body) && c.body[0].Owner === TC)).toBe(true);
  await expect(page.locator('#bulkBar')).toBeHidden();
  // Reassigning from the details keeps a not-yet-captured lead "to capture".
  await page.click('#enqBody tr:has-text("Walk-in WhatsApp") td:nth-child(3)');
  await page.selectOption('#edOwner', '');
  await expect.poll(() => leads.find(l => l.Id === 27).Owner).toBe('');
  expect(leads.find(l => l.Id === 27).ScEnquiries).toBeUndefined();
  expect(JSON.parse(leads.find(l => l.Id === 27).ScAudit)[0].detail).toContain('Riya Tele → Unassigned');
});

test('quotation team: sends the quotation + itinerary by email and WhatsApp; the enquiry is marked Sent', async ({ page }) => {
  const docsReply = { json: { ok: true, docs: [{ kind: 'itinerary', name: 'Agatti-Island-3N-Itinerary.pdf' }, { kind: 'quotation', name: 'Quotation-Q-SCQ1025.pdf' }],
    links: [], skipped: [], email: { ok: true, to: 'anita@example.com' }, whatsapp: { ok: true, sent: 3, via: 'chat' } } };
  const { leads, calls } = await boot(page, { me: QT, docsReply });
  await page.click('#qBody tr:has-text("Anita Sharma") .view-btn');
  await page.click('#qDetail [data-act="senddocs"]');
  const m = page.locator('#modalRoot');
  await expect(m).toContainText('Send documents — Anita Sharma');
  await expect(m.locator('[data-doc]')).toHaveCount(0);          // documents open once a package is chosen
  await m.locator('#docPkg').selectOption('7');
  await expect(m.locator('[data-doc="quotation"]')).toHaveClass(/on/);
  await m.locator('[data-doc="itinerary"]').click();
  await expect(m.locator('#docGo')).toBeDisabled();             // no amount yet
  await m.locator('[data-q="amount"]').fill('85000');
  await expect(m.locator('[data-via="email"]')).toHaveClass(/on/);
  await expect(m.locator('[data-via="whatsapp"]')).toHaveClass(/on/);
  await expect(m.locator('#docEmail')).toHaveValue('anita@example.com');
  await m.locator('#docGo').click();
  await expect(m).toContainText('Email — sent to anita@example.com');
  await expect(m).toContainText('WhatsApp — sent (3 messages)');
  await expect(m).toContainText('quotation marked Sent today');
  const raw = calls.find(c => c.p === '/lead-docs/send').raw;
  for (const want of ['name="lead_id"\r\n\r\n25', 'name="package_id"\r\n\r\n7', 'name="via"\r\n\r\nwhatsapp,email', '"amount":"85000"'])
    expect(raw).toContain(want);
  expect(raw).toMatch(/name="docs"\r\n\r\n(quotation,itinerary|itinerary,quotation)/);
  await expect.poll(() => enqOf(leads[0])[0].status).toBe('sent');
  const e = enqOf(leads[0])[0];
  expect(e).toMatchObject({ qSentAt: today, qAmount: 85000, qRef: 'Q-SCQ1025', qAssignee: QT });
  expect(e.docsSent[0]).toMatchObject({ pkgName: 'Agatti Island 3N', via: ['Email', 'WhatsApp'], email: 'anita@example.com', by: QT });
  expect(JSON.parse(leads[0].ScAudit)[0].detail).toContain('📤 Itinerary, Quotation (Agatti Island 3N) sent by Email & WhatsApp');
  await m.getByRole('button', { name: 'Done' }).click();
  await expect(m.locator('.modal')).toHaveCount(0);
  await expect(page.locator('#qDetail')).toContainText('Documents sent');
});

test('telecaller: no quotation option, brochure only when the package has one; a failed send is not recorded', async ({ page }) => {
  const docsReply = { status: 502, json: { ok: false, docs: [{ kind: 'itinerary', name: 'x.pdf' }], links: [], skipped: [],
    whatsapp: { ok: false, sent: 0, error: "Customer's 24-hour window has closed" } } };
  const { leads } = await boot(page, { me: TC, docsReply });
  await page.click('#sideNav [data-page="enquiries"]');
  await page.click('#enqBody tr:has-text("Anita Sharma") td:nth-child(3)');
  await page.click('#drawer [data-act="senddocs"]');
  const m = page.locator('#modalRoot');
  await m.locator('#docPkg').selectOption('8');
  await expect(m.locator('[data-doc="quotation"]')).toHaveCount(0);
  await expect(m.locator('[data-doc="brochure"]')).toBeDisabled();
  await m.locator('[data-doc="itinerary"]').click();
  await m.locator('[data-via="email"]').click();                 // WhatsApp only
  await m.locator('#docGo').click();
  await expect(m).toContainText("WhatsApp — not sent: Customer's 24-hour window has closed");
  await expect(m.locator('#docRetry')).toBeVisible();
  expect(enqOf(leads[0])[0].docsSent).toBeUndefined();
  expect(enqOf(leads[0])[0].status).toBe('pending');
});

test('quotation team: Quotation Calculation tab — package price, charges, discount, tax → saved and sent with the breakdown', async ({ page }) => {
  const docsReply = { json: { ok: true, docs: [{ kind: 'quotation', name: 'Quotation.pdf' }], links: [], skipped: [], whatsapp: { ok: true, sent: 2, via: 'chat' } } };
  const { leads, calls } = await boot(page, { me: QT, docsReply });
  await page.click('#qBody tr:has-text("Anita Sharma") .view-btn');
  await page.click('#qDetail [data-edtab="calc"]');
  const box = page.locator('#calcBox');
  await box.locator('[data-c="pkgId"]').selectOption('7');
  await expect(box.locator('[data-c="adultPrice"]')).toHaveValue('24000');
  await box.locator('[data-addch="Ferry tickets"]').click();
  await box.locator('[data-ch="0"][data-k="amount"]').fill('1500');
  await box.locator('[data-c="disc"]').fill('10');
  // 2 × 24000 + ferry 1500 × 2 = 51000; −10% = 45900; +5% GST = 48195
  await expect(box.locator('.calcsum .cl.total')).toContainText('48,195');
  await expect(box.locator('.calcsum')).toContainText('Discount 10%');
  await box.locator('[data-calc="save"]').click();
  await expect.poll(() => enqOf(leads[0])[0].calc?.total).toBe(48195);
  expect(enqOf(leads[0])[0].qAmount).toBe(48195);
  expect(JSON.parse(leads[0].ScAudit)[0].detail).toContain('Quotation');
  // Send → the send-documents modal opens on the package with the calculated total and breakdown.
  await page.click('#qDetail [data-edtab="calc"]');
  await page.locator('#calcBox [data-calc="send"]').click();
  const m = page.locator('#modalRoot');
  await expect(m.locator('#docPkg')).toHaveValue('7');
  await expect(m.locator('[data-q="amount"]')).toHaveValue('48195');
  await expect(m).toContainText('price breakdown from the Quotation Calculation tab');
  await m.locator('[data-via="email"]').click();
  await m.locator('#docGo').click();
  await expect(m).toContainText('WhatsApp — sent (2 messages)');
  const raw = calls.find(c => c.p === '/lead-docs/send').raw;
  expect(raw).toContain('"lines":[');
  expect(raw).toContain('Ferry tickets');
  await expect.poll(() => enqOf(leads[0])[0].status).toBe('sent');
});

test('telecaller: Send message by WhatsApp and Email — logged on the enquiry', async ({ page }) => {
  const docsReply = { json: { ok: true, docs: [], links: [], skipped: [], email: { ok: true, to: 'anita@example.com' }, whatsapp: { ok: true, sent: 1, via: 'chat' } } };
  const { leads, calls } = await boot(page, { me: TC, docsReply });
  await page.click('#sideNav [data-page="enquiries"]');
  await page.click('#enqBody tr:has-text("Anita Sharma") td:nth-child(3)');
  await page.click('#drawer [data-act="sendmsg"]');
  const m = page.locator('#modalRoot');
  await expect(m).toContainText('Send message — Anita Sharma');
  await expect(m.locator('[data-mvia="whatsapp"]')).toHaveClass(/on/);
  await expect(m.locator('#msgGo')).toBeDisabled();
  await m.locator('[data-mvia="email"]').click();
  await expect(m.locator('#msgEmail')).toHaveValue('anita@example.com');
  await m.locator('[data-mtpl="0"]').click();
  await expect(m.locator('#msgText')).toHaveValue(/Hi Anita, just following up/);
  await m.locator('#msgGo').click();
  await expect(m).toContainText('WhatsApp — sent');
  await expect(m).toContainText('Email — sent to anita@example.com');
  await expect(m).toContainText('Recorded on the enquiry');
  const raw = calls.find(c => c.p === '/lead-docs/send').raw;
  for (const want of ['name="mode"\r\n\r\nmessage', 'name="via"\r\n\r\nwhatsapp,email', 'name="email"\r\n\r\nanita@example.com', 'Hi Anita, just following up'])
    expect(raw).toContain(want);
  await expect.poll(() => enqOf(leads[0])[0].msgsSent?.length).toBe(1);
  expect(enqOf(leads[0])[0].msgsSent[0]).toMatchObject({ via: ['Email', 'WhatsApp'], by: TC });
  expect(JSON.parse(leads[0].ScAudit)[0].detail).toContain('Message sent by Email & WhatsApp');
});

test('WhatsApp Inbox: the open conversation gets Send documents / Send message / Enquiry actions', async ({ page }) => {
  await boot(page, { me: QT, hash: '#inbox' });
  const fr = page.locator('#frames iframe[data-key="chats"]');
  await expect(fr).toHaveCount(1);
  await expect(page.locator('#inboxBar')).toBeHidden();
  await expect.poll(() => page.frames().some(f => f.url().includes('chats.html'))).toBe(true);
  const child = page.frames().find(f => f.url().includes('chats.html'));
  await child.evaluate(() => window.parent.postMessage({ source: 'lv-chats', type: 'thread', leadId: 25 }, '*'));
  const bar = page.locator('#inboxBar');
  await expect(bar).toContainText('Anita Sharma');
  await expect(page.locator('#frames')).toHaveClass(/ibar/);
  await bar.locator('[data-ib="msg"]').click();
  await expect(page.locator('#modalRoot')).toContainText('Send message — Anita Sharma');
  await page.locator('#modalRoot [data-close]').first().click();
  await bar.locator('[data-ib="docs"]').click();
  await expect(page.locator('#modalRoot')).toContainText('Send documents — Anita Sharma');
  await page.locator('#modalRoot [data-close]').first().click();
  await child.evaluate(() => window.parent.postMessage({ source: 'lv-chats', type: 'thread', leadId: null }, '*'));
  await expect(bar).toBeHidden();
  await expect(page.locator('#frames')).not.toHaveClass(/ibar/);
});

test('admin settings: auto-assignment pool → Lead Routing, assign waiting leads now, resources library', async ({ page }) => {
  const { leads, calls } = await boot(page);
  await page.click('#sideNav [data-page="settings"]');
  await expect(page.locator('#sUnassigned')).toContainText('1 lead without a telecaller');
  page.once('dialog', d => d.accept());
  await page.click('#btnAssignNow');
  await expect.poll(() => leads.find(l => l.Id === 27).Owner).toBe(TC);
  await page.selectOption('#sTcAssign', 'round');
  await page.click('[data-addres="rates"]');
  await page.locator('#sRes [data-k="name"]').last().fill('B2B rates 2027');
  await page.locator('#sRes [data-k="url"]').last().fill('https://example.com/rates.pdf');
  await page.fill('#sCharges', 'Ferry tickets, 1500, per person\nAirport transfer, 1200, total');
  await page.click('#btnSaveSettings');
  await expect.poll(() => calls.some(c => c.m === 'PATCH' && c.body?.lead_routing)).toBe(true);
  const cfgPatch = calls.find(c => c.m === 'PATCH' && c.body?.scallops_config);
  const cfg = JSON.parse(cfgPatch.body.scallops_config);
  expect(cfg).toMatchObject({ tcAssign: 'round', tcAway: [], links: { rates: 'https://example.com/rates.pdf' } });
  expect(cfg.resources[0]).toMatchObject({ kind: 'rates', name: 'B2B rates 2027' });
  expect(cfg.charges).toEqual([{ label: 'Ferry tickets', amount: 1500, per: 'person' }, { label: 'Airport transfer', amount: 1200, per: 'total' }]);
  const routing = JSON.parse(calls.find(c => c.m === 'PATCH' && c.body?.lead_routing).body.lead_routing);
  expect(routing).toMatchObject({ enabled: true, scallops: true, rules: { [TC]: { inPool: true }, [QT]: { inPool: false } } });
  expect(routing.modes).toContain('roundrobin');
});

test('admin: a Basic Enquiry goes to the available telecaller and the picked rate sheet is sent at once', async ({ page }) => {
  const docsReply = { json: { ok: true, docs: [{ kind: 'resource', rkind: 'rates', name: 'B2B-rates-2027.pdf' }], links: [], skipped: [], whatsapp: { ok: true, sent: 2, via: 'meta' } } };
  const { leads, calls } = await boot(page, { docsReply, clientExtra: { scallops_config: JSON.stringify({ roles: { [TC]: 'tc', [QT]: 'qt' },
    resources: [{ id: 'r1', kind: 'rates', name: 'B2B rates 2027', url: 'https://example.com/rates.pdf' }] }) } });
  await page.click('#sideNav [data-page="newenq"]');
  await page.click('#wiz .chip[data-v="B2B"]');
  await page.fill('#wiz input[data-w="cust.phone"]', '+91 90000 22222');
  await page.fill('#wiz input[data-w="cust.name"]', 'Kiran Das');
  await page.fill('#wiz input[data-w="cust.agency"]', 'Blue Seas');
  await page.click('#wiz .chip[data-v="Phone Call"]');
  await expect(page.locator('#wiz select[data-w="tc"]')).toContainText('Automatic — Riya Tele');
  await page.click('#wiz [data-wnext]');
  await page.click('#wiz [data-cat="basic"]');
  await page.click('#wiz [data-ask="b2b_rates"]');
  await page.click('#wiz [data-wnext]');
  await page.check('#wiz [data-wres="r:r1"]');
  await page.click('#wiz .chip[data-v="whatsapp"]');
  await page.click('#wiz [data-wsave]');
  await expect(page.locator('#wiz .done-box')).toContainText('Telecaller: Riya Tele');
  const row = leads.find(l => l.Id === 99);
  expect(row.Owner).toBe(TC);
  const raw = calls.find(c => c.p === '/lead-docs/send').raw;
  expect(raw).toContain('name="resources"\r\n\r\nr1');
  expect(raw).toContain('name="via"\r\n\r\nwhatsapp');
  await expect.poll(() => enqOf(leads.find(l => l.Id === 99))[0].docsSent?.length).toBe(1);
});

test('Enquiries: call status — set on a customer, filtered by the call status chips', async ({ page }) => {
  const { leads } = await boot(page, { me: TC });
  await page.click('#sideNav [data-page="enquiries"]');
  await expect(page.locator('#enqCalls')).toContainText('Did Not Answer');
  await page.click('#enqBody tr:has-text("Anita Sharma") td:nth-child(3)');
  await page.click('#drawer [data-callst="dna"]');
  await expect.poll(() => JSON.parse(leads[0].ScCustomer).callSt).toBe('dna');
  expect(JSON.parse(leads[0].ScCustomer)).toMatchObject({ callBy: TC, agency: 'Travel World' });
  expect(JSON.parse(leads[0].ScAudit)[0].detail).toContain('Call status: Did Not Answer');
  await page.click('#drawer #edClose');
  await page.click('#enqCalls [data-call="dna"]');
  await expect(page.locator('#enqBody tr')).toHaveCount(1);
  await expect(page.locator('#enqBody')).toContainText('Anita Sharma');
  await expect(page.locator('#enqBody')).toContainText('📵 Did Not Answer');
  await page.click('#enqCalls [data-call="busy"]');
  await expect(page.locator('#enqBody')).toContainText('No enquiries match');
});

test('Enquiries: staff filter (several at once) and quotation team member filter', async ({ page }) => {
  const { leads } = await boot(page);
  leads; // admin sees everything
  await page.click('#sideNav [data-page="enquiries"]');
  await expect(page.locator('#enqBody tr')).toHaveCount(2);
  await page.click('#fStaffBtn');
  await page.check('#fStaffPop [data-staff="' + QT + '"]');
  await expect(page.locator('#fStaffBtn')).toHaveText('👥 Arun Quotes');
  await expect(page.locator('#enqBody tr')).toHaveCount(1);           // the quotation given to Arun
  await expect(page.locator('#enqBody')).toContainText('Riya Mehta');
  await page.check('#fStaffPop [data-staff="' + TC + '"]');
  await expect(page.locator('#fStaffBtn')).toHaveText('👥 2 staff');
  await expect(page.locator('#enqBody tr')).toHaveCount(2);
  await page.check('#fStaffPop [data-staff=""]');
  await expect(page.locator('#fStaffBtn')).toHaveText('👥 All staff');
  await page.click('#page-enquiries .phead h1');
  await expect(page.locator('#fStaffPop')).toBeHidden();
  await page.selectOption('#fQt', '__none');
  await expect(page.locator('#enqBody tr')).toHaveCount(1);
  await expect(page.locator('#enqBody')).toContainText('Anita Sharma');
  await page.selectOption('#fQt', QT);
  await expect(page.locator('#enqBody')).toContainText('Riya Mehta');
});

test('quotation team member: sees only the requests given to them or still in the queue', async ({ page }) => {
  const QT2 = 'quote2@scallops.example';
  const { leads } = await boot(page, { me: QT2, clientExtra: { team_emails: `${TC},${QT},${QT2}`, team_names: JSON.stringify({ [TC]: 'Riya Tele', [QT]: 'Arun Quotes', [QT2]: 'Meera Quotes' }),
    scallops_config: JSON.stringify({ roles: { [TC]: 'tc', [QT]: 'qt', [QT2]: 'qt' } }) } });
  leads;
  await expect(page.locator('#qBody')).toContainText('Anita Sharma');      // unassigned → queue
  await expect(page.locator('#qBody')).not.toContainText('Riya Mehta');    // given to Arun only
});

test('New enquiry: WhatsApp and Email buttons open the customer chat / the email app', async ({ page }) => {
  await boot(page, { me: TC });
  await page.click('#sideNav [data-page="newenq"]');
  await page.fill('#wiz input[data-w="cust.phone"]', '98111 22233');
  await page.fill('#wiz input[data-w="cust.name"]', 'John Dsouza');
  await page.fill('#wiz input[data-w="cust.email"]', 'john@example.com');
  await page.evaluate(() => { window.open = (u) => { window._opened = u; }; });
  await page.click('#wiz [data-contact="wa"]');
  expect(await page.evaluate(() => window._opened)).toContain('https://wa.me/919811122233?text=Hello%20John');
  const href = await page.evaluate(() => new Promise(res => { const orig = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () { res(this.href); HTMLAnchorElement.prototype.click = orig; };
    document.querySelector('#wiz [data-contact="mail"]').click(); }));
  expect(href).toMatch(/^mailto:john@example\.com\?subject=/);
  expect(decodeURIComponent(href)).toContain('hello@thescallops.com');
  await expect(page.locator('#wiz')).toContainText('Email: from hello@thescallops.com');
});

test('Package Catalogue: upload a PDF, open it, send it from an enquiry, remove it', async ({ page }) => {
  const docsReply = { json: { ok: true, docs: [{ kind: 'resource', rkind: 'package', name: 'Agatti-Island-3N-details.pdf' }], links: [], skipped: [], whatsapp: { ok: true, sent: 2, via: 'chat' } } };
  const { calls, clientState } = await boot(page, { me: TC, docsReply });
  await page.click('#sideNav [data-page="catalogue"]');
  await expect(page.locator('#catList')).toContainText('No documents yet');
  await page.click('#btnCatUp');
  await page.selectOption('#catKind', 'brochure');
  await page.selectOption('#catPkg', '7');
  await page.fill('#catName', 'Agatti Island 3N details');
  await page.setInputFiles('#catFile', { name: 'agatti.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 test') });
  await page.click('#catGo');
  await expect(page.locator('#catList')).toContainText('Agatti Island 3N details');
  await expect(page.locator('#catList')).toContainText('Brochure · 🏝️ Agatti Island 3N · 200 KB');
  await expect(page.locator('#catList a:has-text("Open PDF")')).toHaveAttribute('href', /\/lead-docs\/file\/scdocs\/9\//);
  const raw = calls.find(c => c.p === '/lead-docs/upload');
  expect(raw).toBeTruthy();
  // Offered in Send documents for that package.
  await page.click('#sideNav [data-page="enquiries"]');
  await page.click('#enqBody tr:has-text("Anita Sharma") td:nth-child(3)');
  await page.click('#drawer [data-act="senddocs"]');
  const m = page.locator('#modalRoot');
  await m.locator('#docPkg').selectOption('7');
  await m.locator('[data-dres="u1"]').check();
  await m.locator('[data-via="email"]').click();
  await m.locator('#docGo').click();
  await expect(m).toContainText('WhatsApp — sent');
  expect(calls.find(c => c.p === '/lead-docs/send').raw).toContain('name="resources"\r\n\r\nu1');
  await m.getByRole('button', { name: 'Done' }).click();
  await page.click('#drawer #edClose');
  // Remove (the uploader may).
  await page.click('#sideNav [data-page="catalogue"]');
  page.once('dialog', d => d.accept());
  await page.click('#catList [data-catrm="u1"]');
  await expect(page.locator('#catList')).toContainText('No documents yet');
  expect(JSON.parse(clientState.scallops_config).resources).toEqual([]);
});

test('saving an enquiry: one write — sharing with the Quotation Team rides in the same save', async ({ page }) => {
  const { calls } = await boot(page, { me: QT });
  await page.click('#qBody tr:has-text("Anita Sharma") .view-btn');
  const before = calls.length;
  await page.click('#qDetail button:has-text("Assign to me")');
  await expect(page.locator('#qDetail')).toContainText('Arun Quotes');
  await expect.poll(() => calls.slice(before).filter(c => c.m === 'PATCH').length).toBe(1);
});

test('telecaller: a quotation still reaches the Quotation Team when the server refuses sharing for a moment', async ({ page }) => {
  const { leads, calls } = await boot(page, { me: TC, shareDown: true });
  await page.click('#sideNav [data-page="newenq"]');
  await page.click('#wiz .chip[data-v="B2C"]');
  await page.fill('#wiz input[data-w="cust.phone"]', '9811122233');
  await page.fill('#wiz input[data-w="cust.name"]', 'John Dsouza');
  await page.click('#wiz .chip[data-v="WhatsApp"]');
  await page.click('#wiz [data-wnext]');
  await page.click('#wiz [data-cat="package"]');
  await page.click('#wiz [data-wnext]');
  await page.click('#wiz [data-pkg="7"]');
  await page.click('#wiz [data-wnext]');
  await page.fill('#wiz input[data-w="req.travelDate"]', '2027-01-10');
  await page.locator('#wiz input[data-w="req.travelDate"]').dispatchEvent('change');
  await page.click('#wiz .chips[data-w="req.islands"] .chip[data-v="Kavaratti"]');
  await page.click('#wiz .chips[data-w="req.resort"] .chip[data-v="4 Star"]');
  await page.click('#wiz .chips[data-w="req.meal"] .chip[data-v="Half Board (MAP)"]');
  await page.click('#wiz [data-wnext]');
  await page.selectOption('#wiz select[data-w="assignee"]', QT);
  await page.click('#wiz [data-wsave]');
  await expect(page.locator('#wiz')).toContainText('sent to the Quotation Team');
  await expect(page.locator('text=Could not save')).toHaveCount(0);
  expect(calls.some(c => (c.m === 'PATCH' || c.m === 'POST') && c.body && 'SharedWith' in c.body)).toBe(true);   // tried, refused
  const e = enqOf(leads.find(l => l.Id === 99))[0];
  expect(e).toMatchObject({ kind: 'quotation', status: 'pending', qAssignee: QT });
});

// Lead 25's quotation with what an enquiry gathers over time: two attached documents (one since deleted
// from storage), a package, a quotation amount and a catalogue rate sheet sent before.
const withDocs = leads => { const l = leads.find(x => x.Id === 25); const e = JSON.parse(l.ScEnquiries)[0];
  Object.assign(e, { pkgId: '7', qAmount: 48000, qRef: 'Q-77', status: 'in_progress', qAssignee: QT,
    files: [{ key: 'scdocs/9/e/' + 'a'.repeat(32) + '.pdf', name: 'ID-proof.pdf', size: 120000, type: 'pdf', at: now, by: TC },
      { key: 'scdocs/9/e/' + '0'.repeat(32) + '.pdf', name: 'Old-ticket.pdf', size: 90000, type: 'pdf', at: now, by: TC }],
    docsSent: [{ at: now, by: TC, docs: ['rates'], files: ['Rate-Sheet.pdf'], via: ['Email'], res: ['u1'] }] });
  l.ScEnquiries = JSON.stringify([e]); };
const RATES = { scallops_config: JSON.stringify({ roles: { [TC]: 'tc', [QT]: 'qt' }, senderEmail: 'hello@thescallops.com',
  resources: [{ id: 'u1', kind: 'rates', name: 'Rate Sheet', url: WORKER + '/lead-docs/file/scdocs/9/' + '1'.repeat(32) + '.pdf', file: true }] }) };
async function openEmailFor(page) {
  await page.click('#qBody tr:has-text("Anita Sharma") .view-btn');
  await page.click('#qDetail [data-act="email"]');
  await expect(page.locator('#emBody .ematt')).toHaveCount(5);
  await expect(page.locator('#emBody')).not.toContainText('checking…');
}

test('✉️ Email: the enquiry\'s documents are attached automatically, reviewed and sent from the CRM', async ({ page }) => {
  const { calls, leads } = await boot(page, { me: QT, leadsPatch: withDocs, clientExtra: RATES });
  await openEmailFor(page);
  await expect(page.locator('#emTo')).toHaveValue('anita@example.com');
  const row = t => page.locator('#emBody .ematt', { hasText: t });
  await expect(row('ID-proof.pdf')).toContainText('117 KB');
  await expect(row('Old-ticket.pdf')).toContainText('deleted from storage');          // missing: flagged, unticked, can't be ticked
  await expect(row('Old-ticket.pdf').locator('input')).not.toBeChecked();
  await expect(row('Old-ticket.pdf').locator('input')).toBeDisabled();
  await expect(row('Agatti-Island-3N-Brochure.pdf')).toContainText('Package brochure');
  await expect(row('Quotation-Q-77.pdf')).toContainText('₹48,000');
  await expect(row('Rate-Sheet.pdf')).toContainText('Sent before');
  await expect(page.locator('#emMeter')).toContainText('469 KB of 25 MB');
  await row('Rate-Sheet.pdf').locator('input').uncheck();                               // the user decides what goes
  await page.fill('#emCc', 'boss@example.com');
  await expect(page.locator('#emSend')).toContainText('3 files');
  await page.click('#emSend');
  await expect(page.locator('#emBody')).toContainText('Sent from the CRM to anita@example.com (cc boss@example.com)');
  await expect(page.locator('#emBody')).toContainText('Recorded on the enquiry');
  const sent = calls.find(c => c.p === '/lead-docs/email' && c.body.mode === 'send').body;
  expect(sent.items.map(x => x.t)).toEqual(['file', 'pkg', 'quote']);
  expect(sent.items[0].key).toContain('a'.repeat(32));
  expect(sent.items[2].quote).toMatchObject({ amount: 48000, ref: 'Q-77', islands: 'Agatti' });
  expect(sent).toMatchObject({ to: 'anita@example.com', cc: 'boss@example.com', subject: expect.stringContaining('#SCQ1025') });
  const l = leads.find(x => x.Id === 25), e = JSON.parse(l.ScEnquiries)[0];
  expect(e.emailsSent[0]).toMatchObject({ via: 'crm', to: ['anita@example.com'], files: ['ID-proof.pdf', 'Agatti-Island-3N-Brochure.pdf', 'Quotation-Q-77.pdf'] });
  expect(l.ScAudit).toContain('Email sent from the CRM to anita@example.com');
  await page.click('#emFoot [data-close]');
  await expect(page.locator('#qDetail')).toContainText('Sent to anita@example.com · 3 attachments');
});

test('✉️ Email: Open in Outlook downloads a draft with the files attached, recorded on the enquiry', async ({ page }) => {
  const { calls, leads } = await boot(page, { me: QT, leadsPatch: withDocs, clientExtra: RATES });
  await openEmailFor(page);
  const dl = page.waitForEvent('download');
  await page.click('#emOutlook');
  expect((await dl).suggestedFilename()).toBe('Your-Lakshadweep-enquiry-SCQ1025-Scallops-Holidays.eml');
  await expect(page.locator('#emBody')).toContainText('Outlook draft downloaded');
  expect(calls.find(c => c.p === '/lead-docs/email' && c.body.mode === 'eml').body.items).toHaveLength(4);
  const e = JSON.parse(leads.find(x => x.Id === 25).ScEnquiries)[0];
  expect(e.emailsSent[0]).toMatchObject({ via: 'outlook', files: expect.arrayContaining(['ID-proof.pdf', 'Rate-Sheet.pdf']) });
  expect(leads.find(x => x.Id === 25).ScAudit).toContain('Outlook draft created for anita@example.com');
});

test('✉️ Email: a file deleted after the review stops the send and is flagged', async ({ page }) => {
  const { leads } = await boot(page, { me: QT, leadsPatch: withDocs, clientExtra: RATES, missingOnSend: true });
  await openEmailFor(page);
  await page.click('#emSend');
  await expect(page.locator('.toast, #toast').first()).toContainText('Not sent');
  await expect(page.locator('#emBody .ematt', { hasText: 'ID-proof.pdf' }).locator('input')).not.toBeChecked();
  expect(JSON.parse(leads.find(x => x.Id === 25).ScEnquiries)[0].emailsSent).toBeUndefined();
});

test('📎 Documents: attach files to an enquiry, add more from the email composer, remove one', async ({ page }) => {
  const { calls, leads } = await boot(page, { me: QT });
  await page.click('#qBody tr:has-text("Anita Sharma") .view-btn');
  await page.setInputFiles('#enqFileIn', [{ name: 'Passport.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 a') },
    { name: 'virus.exe', mimeType: 'application/octet-stream', buffer: Buffer.from('MZ') }]);
  await expect(page.locator('#qDetail .enqfile')).toHaveCount(1);
  await expect(page.locator('#qDetail .enqfile')).toContainText('Passport.pdf');
  expect(calls.filter(c => c.p === '/lead-docs/enq-upload')).toHaveLength(1);           // the .exe never left the browser
  const enq = () => JSON.parse(leads.find(x => x.Id === 25).ScEnquiries)[0];
  expect(enq().files).toMatchObject([{ name: 'Passport.pdf', type: 'pdf', by: QT }]);
  // The composer picks it up, and a file added there is kept on the enquiry too.
  await page.click('#qDetail [data-act="email"]');
  await expect(page.locator('#emBody .ematt', { hasText: 'Passport.pdf' })).toContainText('117 KB');
  await page.setInputFiles('#emFiles', [{ name: 'Ferry-ticket.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 b') }]);
  await expect(page.locator('#emBody .ematt', { hasText: 'Ferry-ticket.pdf' })).toContainText('Added now');
  expect(enq().files.map(f => f.name)).toEqual(['Passport.pdf', 'Ferry-ticket.pdf']);
  await page.click('#emFoot [data-close]');
  await expect(page.locator('#qDetail .enqfile')).toHaveCount(2);                        // the details show it too
  page.once('dialog', d => d.accept());
  await page.locator('#qDetail .enqfile', { hasText: 'Passport.pdf' }).locator('[data-act="fileremove"]').click();
  await expect(page.locator('#qDetail .enqfile')).toHaveCount(1);
  await expect(page.locator('#qDetail .enqfile')).toContainText('Ferry-ticket.pdf');
  expect(enq().files.map(f => f.name)).toEqual(['Ferry-ticket.pdf']);
  await expect.poll(() => calls.some(c => c.p === '/lead-docs/enq-remove' && c.body.key.includes('1'.repeat(32)))).toBe(true);
  expect(leads.find(x => x.Id === 25).ScAudit).toContain('Document removed — Passport.pdf');
});

test('Package Catalogue: package PDFs act as packages — several uploaded at once, edited, picked and sent', async ({ page }) => {
  const docsReply = { json: { ok: true, docs: [{ kind: 'brochure', name: 'Agatti-Water-Sports-brochure.pdf' }], links: [], skipped: [], whatsapp: { ok: true, sent: 2, via: 'chat' } } };
  const { calls } = await boot(page, { me: QT, docsReply });
  await page.click('#sideNav [data-page="catalogue"]');
  await expect(page.locator('#sideNav [data-page="packages"]')).toHaveCount(0);   // Packages is the PDF catalogue now
  await page.click('#btnCatUp');
  await expect(page.locator('#catPkgFields')).toBeVisible();                      // price / nights / destination for packages
  await page.fill('#catPrice', '18500');
  await page.fill('#catNights', '3');
  await page.fill('#catDest', 'Agatti Island');
  await page.setInputFiles('#catFile', [
    { name: 'Agatti_Water_Sports.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 a') },
    { name: 'Bangaram-Escape.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 b') }]);
  await expect(page.locator('#catMulti')).toContainText('2 PDFs');
  await page.click('#catGo');
  await expect(page.locator('#catList')).toContainText('Agatti Water Sports');
  await expect(page.locator('#catList')).toContainText('Bangaram Escape');
  await expect(page.locator('#catList .catc:has-text("Agatti Water Sports")')).toContainText('📍 Agatti Island · 3N / 4D · ₹18,500 / person');
  expect(calls.filter(c => c.p === '/lead-docs/upload')).toHaveLength(2);
  await page.click('#catList [data-cated="u2"]');
  await page.fill('#cePrice', '21000');
  await page.click('#ceGo');
  await expect(page.locator('#catList .catc:has-text("Bangaram Escape")')).toContainText('₹21,000 / person');
  // Sent from an enquiry: the package PDF goes as the brochure, no generated itinerary.
  await page.click('#sideNav [data-page="quotation"]');
  await page.click('#qBody tr:has-text("Anita Sharma") .view-btn');
  await page.click('#qDetail [data-act="senddocs"]');
  const m = page.locator('#modalRoot');
  await m.locator('#docPkg').selectOption('c:u1');
  await expect(m.locator('[data-doc="brochure"]')).toHaveClass(/on/);
  await expect(m.locator('[data-doc="brochure"]')).toContainText('Package PDF');
  await expect(m.locator('[data-doc="itinerary"]')).toHaveCount(0);
  await m.locator('[data-doc="quotation"]').click();               // quotation off — just the PDF
  await m.locator('[data-via="email"]').click();
  await m.locator('#docGo').click();
  await expect(m).toContainText('WhatsApp — sent');
  const raw = calls.find(c => c.p === '/lead-docs/send').raw;
  expect(raw).toContain('name="package_id"\r\n\r\nc:u1');
  expect(raw).toContain('name="docs"\r\n\r\nbrochure');
});

test('Package Catalogue: an admin deletes the old package list after typing DELETE', async ({ page }) => {
  const { calls } = await boot(page);
  await page.click('#sideNav [data-page="catalogue"]');
  await expect(page.locator('#catOld')).toContainText('2 packages');
  page.once('dialog', d => d.accept('nope'));
  await page.click('[data-taclear="packages"]');
  expect(calls.some(c => c.p === '/lead-docs/ta-clear')).toBe(false);
  page.once('dialog', d => d.accept('DELETE'));
  await page.click('[data-taclear="packages"]');
  await expect(page.locator('#catOld')).toBeEmpty();
  expect(calls.find(c => c.p === '/lead-docs/ta-clear').body).toEqual({ kind: 'packages' });
});
