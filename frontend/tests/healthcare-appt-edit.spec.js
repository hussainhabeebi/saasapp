// Dashboard → 📅 Appointments for a Healthcare account: Edit changes the doctor, date and a real free
// slot (from /healthcare/availability) and saves through PATCH /healthcare/appointments. Lab tests keep
// the plain time field. Worker routes stubbed.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dashboardUrl = 'file://' + path.resolve(__dirname, '../dashboard.html');

async function boot(page) {
  const patches = [];
  await page.route('**/*', (route) => (route.request().url().startsWith('file://') ? route.continue() : route.abort()));
  await page.route('**/healthcare/**', (route) => {
    const req = route.request(), u = new URL(req.url());
    if (u.pathname.endsWith('/healthcare/doctors')) return route.fulfill({ json: { list: [{ id: 10, name: 'Dr. Nair', status: 'active' }, { id: 11, name: 'Dr. Menon', status: 'active' }] } });
    if (u.pathname.endsWith('/healthcare/availability')) return route.fulfill({ json: { list: u.searchParams.get('doctor_id') === '11' ? [{ start_time: '15:00', end_time: '15:30' }] : [{ start_time: '09:00', end_time: '09:30' }] } });
    if (u.pathname.endsWith('/healthcare/appointments') && req.method() === 'PATCH') { patches.push(req.postDataJSON()); return route.fulfill({ json: { ok: true } }); }
    if (u.pathname.endsWith('/healthcare/appointments')) return route.fulfill({ json: { list: [] } });
    if (u.pathname.endsWith('/healthcare/services')) return route.fulfill({ json: { list: [] } });
    return route.fulfill({ json: {} });
  });
  await page.goto(dashboardUrl, { waitUntil: 'domcontentloaded' });
  await page.evaluate(() => {
    document.getElementById('app').classList.add('show');
    document.getElementById('gate')?.style.setProperty('display', 'none');
    // @ts-ignore
    clientRecord = { healthcare_enabled: 'Yes', client_name: 'Mooss' };
    // @ts-ignore
    _apptServices = [{ Id: 5, name: 'Abhyanga', status: 'active' }, { Id: 6, name: 'Blood test', status: 'active', service_type: 'lab_test' }];
    // @ts-ignore
    _apptBookings = [{ Id: 99, id: 99, customer_name: 'Anu', customer_phone: '919000000001', patient_name: 'Anu', service_id: 5, doctor_id: 10, appointment_date: '2026-12-02', appt_date: '2026-12-02', start_time: '10:00', appt_time: '10:00', status: 'confirmed' }];
  });
  return patches;
}

test('healthcare appointment edit: change doctor and date, pick a free slot', async ({ page }) => {
  const patches = await boot(page);
  await page.evaluate(() => { /* @ts-ignore */ openEditAppt('99'); });
  await expect(page.locator('#apDoctorWrap')).toBeVisible();
  await expect(page.locator('#apDoctor')).toHaveValue('10');
  await expect(page.locator('#apSlot')).toHaveValue('10:00'); // current time kept
  await expect(page.locator('#apTime')).toBeHidden();
  await page.locator('#apDoctor').selectOption('11');
  await expect(page.locator('#apSlotHint')).toHaveText('1 free slot');
  await page.locator('#apSlot').selectOption('15:00');
  await page.locator('#apDate').fill('2026-12-04');
  await page.locator('#apDate').dispatchEvent('change');
  await expect(page.locator('#apSlot')).toHaveValue('');
  await page.locator('#saveApptBtn').click();
  await expect(page.locator('#apptModalMsg')).toHaveText('Choose a time.');
  await page.locator('#apSlot').selectOption('15:00');
  await page.locator('#saveApptBtn').click();
  await expect.poll(() => patches.length).toBe(1);
  expect(patches[0]).toMatchObject({ id: 99, doctor_id: 11, appointment_date: '2026-12-04', start_time: '15:00' });
});

test('healthcare lab test: no doctor, plain time field', async ({ page }) => {
  const patches = await boot(page);
  await page.evaluate(() => { /* @ts-ignore */ openEditAppt('99'); });
  await page.locator('#apService').selectOption('6');
  await expect(page.locator('#apDoctorWrap')).toBeHidden();
  await expect(page.locator('#apTime')).toBeVisible();
  await page.locator('#apTime').fill('08:30');
  await page.locator('#saveApptBtn').click();
  await expect.poll(() => patches.length).toBe(1);
  expect(patches[0]).toMatchObject({ doctor_id: 0, start_time: '08:30', service_id: 6 });
});
