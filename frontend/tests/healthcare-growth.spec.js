// healthcare.html: edit appointments (doctor, date, real slot), move a doctor to another department,
// a service's follow-up interval, the 🔁 Follow-ups and 📣 Campaigns tabs, and the 🛍️ Shop tab that
// shows only when E-commerce is on. Hermetic file:// page with the worker's routes stubbed.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pageUrl = (q = '') => 'file://' + path.resolve(__dirname, '../healthcare.html') + '?client=7&token=t&embed=1' + q;

async function open(page, q = '') {
  const calls = [];
  const state = {
    departments: [{ id: 1, name: 'Panchakarma' }, { id: 2, name: 'Kayachikitsa' }],
    doctors: [{ id: 10, department_id: 1, name: 'Dr. Nair', status: 'active' }, { id: 11, department_id: 2, name: 'Dr. Menon', status: 'active' }],
    services: [{ id: 5, name: 'Abhyanga', description: 'Oil massage', status: 'active', department_id: 1, duration_minutes: 60, recall_days: 40 }],
    appointments: [{ id: 99, patient_name: 'Anu', patient_phone: '919000000001', service_id: 5, doctor_id: 10, doctor_name: 'Dr. Nair', service_name: 'Abhyanga', appointment_date: '2026-12-02', start_time: '10:00', end_time: '11:00', status: 'confirmed', source: 'dashboard' }],
    recallSettings: { enabled: 0, default_days: 30, template_name: '', template_language: 'en', template_vars: 2, message: 'Hi {name}', send_start: 9, send_end: 20 },
    recalls: [{ id: 3, patient_name: 'Babu', patient_phone: '919000000002', visit_date: '2026-11-01', due_date: '2026-12-01', days: 30, status: 'scheduled', service_name: 'Abhyanga', doctor_name: 'Dr. Nair' }],
    campaigns: [],
  };
  await page.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.protocol === 'file:') return route.continue();
    const p = url.pathname, m = req.method(), body = m === 'GET' ? null : req.postDataJSON();
    if (m !== 'GET') calls.push({ method: m, path: p, body });
    const ok = (json) => route.fulfill({ json });
    if (p === '/healthcare/departments') return ok({ list: state.departments });
    if (p === '/healthcare/doctors') { const d = url.searchParams.get('department_id'); return ok(m === 'GET' ? { list: state.doctors.filter((x) => !d || String(x.department_id) === d) } : { ok: true }); }
    if (p === '/healthcare/services') return ok(m === 'GET' ? { list: state.services } : { ok: true });
    if (p === '/healthcare/appointments') return ok(m === 'GET' ? { list: state.appointments } : { ok: true });
    if (p === '/healthcare/availability') return ok({ list: [{ start_time: '09:00', end_time: '10:00' }, { start_time: '12:00', end_time: '13:00' }], gcal_connected: false });
    if (['/healthcare/schedules', '/healthcare/insurance'].includes(p)) return ok({ list: [] });
    if (p === '/healthcare/settings' || p === '/healthcare/analytics' || p === '/healthcare/sahara-settings') return ok({});
    if (p === '/healthcare/recall-settings') { if (m === 'PATCH') Object.assign(state.recallSettings, body, { enabled: body.enabled ? 1 : 0 }); return ok(state.recallSettings); }
    if (p === '/healthcare/recalls') {
      if (m === 'PATCH') { const r = state.recalls.find((x) => x.id === body.id); Object.assign(r, body); return ok(r); }
      return ok({ list: state.recalls, counts: { scheduled: state.recalls.filter((x) => x.status === 'scheduled').length }, due_this_week: 1 });
    }
    if (p === '/healthcare/recalls/send') { state.recalls[0].status = 'sent'; return ok({ ok: true }); }
    if (p === '/healthcare/campaigns') {
      if (m === 'POST') { const c = { id: 1, status: 'draft', audience_count: 0, sent_count: 0, failed_count: 0, ...body }; state.campaigns.push(c); return ok(c); }
      return ok({ list: state.campaigns });
    }
    if (p === '/healthcare/campaigns/preview') return ok({ count: 2, sample: [{ name: 'Anu', phone: '919000000001', last_visit: '2026-10-20', last_service: 'Abhyanga' }, { name: 'Babu', phone: '919000000002', last_visit: '2026-09-01' }] });
    if (p === '/healthcare/campaigns/send') { Object.assign(state.campaigns[0], { status: 'sending', audience_count: 2, sent_count: 2 }); return ok({ ok: true, audience: 2, sent: 2, left: 0 }); }
    if (p === '/ecom/products') return ok({ list: [{ Id: 1, name: 'Dhanwantharam Thailam', price: 320, category: 'Oils', status: 'active' }] });
    if (p === '/ecom/orders') return ok({ list: [{ Id: 1, customer_name: 'Chitra', customer_phone: '919000000003', total: 640, status: 'new', order_date: '2026-11-29', items: '2 x Dhanwantharam Thailam' }] });
    return route.abort();
  });
  page.on('dialog', (d) => d.accept());
  await page.goto(pageUrl(q), { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#appointmentRows')).toContainText('Anu');
  return { calls, state };
}
const tab = (page, name) => page.locator(`.tab[data-page="${name}"]`).click();

test('edit an appointment: change doctor, date and pick a free slot', async ({ page }) => {
  const { calls } = await open(page);
  await tab(page, 'appointments');
  await page.locator('#appointmentRows button', { hasText: 'Edit' }).click();
  await expect(page.locator('#apptTime')).toHaveValue('10:00'); // current slot kept even if not free
  await expect(page.locator('#apptTime option')).toHaveCount(4);
  await page.locator('#apptDoctor').selectOption('11');
  await page.locator('#apptDate').fill('2026-12-03');
  await page.locator('#apptDate').dispatchEvent('change');
  await page.locator('#apptTime').selectOption('12:00');
  await page.locator('#appointmentModal .btn', { hasText: 'Save' }).click();
  const patch = calls.find((c) => c.path === '/healthcare/appointments' && c.method === 'PATCH');
  expect(patch.body).toMatchObject({ id: '99', doctor_id: 11, appointment_date: '2026-12-03', start_time: '12:00' });
});

test('edit a department, and move a doctor to another department', async ({ page }) => {
  const { calls } = await open(page);
  await tab(page, 'directory');
  await page.locator('#departmentList .list-card').first().locator('button', { hasText: 'Edit' }).click();
  await expect(page.locator('#deptName')).toHaveValue('Panchakarma');
  await page.locator('#deptName').fill('Panchakarma Therapy');
  await page.locator('#departmentModal .btn', { hasText: 'Save' }).click();
  expect(calls.find((c) => c.path === '/healthcare/departments').body).toMatchObject({ id: '1', name: 'Panchakarma Therapy' });
  await page.locator('#doctorRows tr', { hasText: 'Dr. Nair' }).locator('button', { hasText: 'Edit' }).click();
  await expect(page.locator('#docDepartment')).toHaveValue('1');
  await page.locator('#docDepartment').selectOption('2');
  await page.locator('#doctorModal .btn', { hasText: 'Save' }).click();
  expect(calls.find((c) => c.path === '/healthcare/doctors').body).toMatchObject({ id: '10', department_id: 2 });
});

test('a service carries its own follow-up interval (blank = default, 0 = none)', async ({ page }) => {
  const { calls } = await open(page);
  await tab(page, 'services');
  await page.locator('#serviceRows button', { hasText: 'Edit' }).click();
  await expect(page.locator('#svcRecall')).toHaveValue('40');
  await page.locator('#svcRecall').fill('0');
  await page.locator('#serviceModal .btn', { hasText: 'Save' }).click();
  expect(calls.find((c) => c.path === '/healthcare/services').body.recall_days).toBe(-1);
});

test('Follow-ups: switch on at 40 days with a template, edit a due date, send now', async ({ page }) => {
  const { calls, state } = await open(page);
  await tab(page, 'followups');
  await expect(page.locator('#recallPage')).toContainText('Babu');
  await page.locator('#rsEnabled').check();
  await page.locator('#recallPage button', { hasText: /^40$/ }).click();
  await page.locator('#rsTemplate').fill('hc_followup_review');
  await page.locator('button', { hasText: 'Save follow-up settings' }).click();
  expect(calls.find((c) => c.path === '/healthcare/recall-settings').body).toMatchObject({ enabled: true, default_days: 40, template_name: 'hc_followup_review' });
  await page.locator('#recallPage button', { hasText: 'Edit' }).click();
  await page.locator('#recallModal button', { hasText: '40 days' }).click();
  await expect(page.locator('#rcDue')).toHaveValue('2026-12-11');
  await page.locator('#recallModal .btn', { hasText: 'Save' }).click();
  expect(state.recalls[0].due_date).toBe('2026-12-11');
  await page.locator('#recallPage button', { hasText: 'Send now' }).click();
  await expect(page.locator('#recallPage')).toContainText('sent');
});

test('Campaigns: pick patients by department, preview, save and send', async ({ page }) => {
  const { calls } = await open(page);
  await tab(page, 'campaigns');
  await page.locator('button', { hasText: '+ New campaign' }).click();
  await page.locator('#cpName').fill('Karkidaka Chikitsa');
  await page.locator('#cpDept').selectOption('1');
  await page.locator('#cpNoVisit').fill('90');
  await page.locator('#cpTemplate').fill('hc_offer');
  await page.locator('button', { hasText: 'Preview patients' }).click();
  await expect(page.locator('#cpCount')).toHaveText('Audience: 2 patients');
  await page.locator('button', { hasText: 'Save & send' }).click();
  await expect(page.locator('#campaignPage')).toContainText('sending');
  const created = calls.find((c) => c.path === '/healthcare/campaigns' && c.method === 'POST');
  expect(created.body).toMatchObject({ name: 'Karkidaka Chikitsa', template_name: 'hc_offer', filters: { department_id: 1, no_visit_days: 90 } });
  expect(calls.some((c) => c.path === '/healthcare/campaigns/send')).toBe(true);
});

test('Shop tab only with E-commerce on, showing products and orders', async ({ page }) => {
  await open(page);
  await expect(page.locator('#tabShop')).toBeHidden();
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await open(page, '&ecom=1');
  await expect(page.locator('#tabShop')).toBeVisible();
  await tab(page, 'shop');
  await expect(page.locator('#shopPage')).toContainText('Dhanwantharam Thailam');
  await expect(page.locator('#shopPage')).toContainText('Chitra');
});
