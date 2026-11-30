# Healthcare: edits, Follow-ups, Campaigns and Shop

These changes came from a hospital client's request list (Ayurveda hospital, Nov 2026).

| Request | Where it is now |
|---|---|
| Edit a doctor appointment (date, time, doctor, other details) | Healthcare → Appointments → **Edit**. Changing the doctor, date or service reloads the doctor's free slots; the current slot stays selectable. In Dashboard → 📅 Appointments, the Edit modal for Healthcare accounts now has a **Doctor** field and a slot picker too (lab tests keep a plain time field). The Worker re-checks the slot on save. |
| Edit a doctor's department | Healthcare → Directory → department **Edit** (name, description, images). The Doctor form now has a **Department** field, so a doctor can be moved to another department. |
| Campaigns | Healthcare → **Campaigns**: patients picked from appointment history (see below). Lead campaigns stay in 📢 Campaigns. |
| Follow-ups after 30 or 40 days | Healthcare → **Follow-ups** (see below). |
| CRM ID for the client | An account setup step, not code. See "Setting up a new hospital account". |
| E-commerce when it is the secondary module | Healthcare → **Shop** tab, shown only when the E-commerce module is switched on for the account. |

Code: `cloudflare-worker/healthcare-recall.js` (logic + routes), hooks in `worker.js`
(`handleHcAppointmentUpdate`, `handleHcAppointmentDelete`, the 15-minute cron), UI in
`frontend/healthcare-growth.js` + `frontend/healthcare.html`, and the dashboard Appointments modal.

## 🔁 Follow-ups (post-visit recall)

- Off until switched on in Healthcare → Follow-ups → Settings.
- When an appointment is marked **Completed**, one follow-up is scheduled for N days after the visit date.
  N is the service's own **Follow-up after visit (days)** (Services → Edit; blank = default, 0 = none),
  otherwise the account default (30 unless changed; quick buttons for 30 / 40 / 60).
- It is sent **on the due date, never earlier**, between the send hours (clinic time zone from bot config).
- It is **skipped** if the patient has already booked another visit after that one.
- Moving the appointment back from Completed cancels a follow-up that has not gone out yet. Deleting the appointment cancels it too.
- Staff can change the send date (quick picks 30 / 40 / 60 / 90 days after the visit) or the wording, skip it, restore it, or **Send now**.
- **Schedule for visits completed in the last 60 days** creates follow-ups for visits completed before the switch was on. Any whose date has already passed are moved to today.
- **Template:** WhatsApp only delivers free-form text within 24 hours of the patient's last message, so a 30–40 day follow-up needs an approved Meta template.
  The template body variables, in this order, are: `{{1}}` patient name, `{{2}}` service, `{{3}}` doctor, `{{4}}` visit date. Pick how many the template uses (0–4).
  With no template, the message goes into the patient's existing Chatwoot conversation. That only reaches patients who wrote in the last 24 hours.

Tables: `healthcare_recall_settings`, `healthcare_recalls` (one per appointment) and a
`healthcare_services.recall_days` column (0 = default, -1 = none, N = days). All three are created lazily by `hrEnsureSchema`.

Routes: `GET/PATCH /healthcare/recall-settings`, `GET/PATCH /healthcare/recalls`,
`POST /healthcare/recalls/send`, `POST /healthcare/recalls/backfill`.

## 📣 Patient campaigns

- Filters: department (matches the service's or the doctor's department), service, doctor, completed visits only or any visit,
  visit date range, **no visit for at least N days**, and "skip patients who already have an upcoming appointment" (on by default).
- **Preview patients** shows the count and the first names. Each phone appears once.
- **Send** freezes the list. The first 25 go out at once, and the rest go out 60 at a time on the 15-minute cron. A campaign can't be sent twice; use **Duplicate**.
  **Stop** halts a campaign that is still sending. **Recipients** shows sent and failed per patient, with the error.
- Message placeholders: `{name} {last_service} {last_visit} {doctor} {clinic}`. Template variables: `{{1}}` name, `{{2}}` last service, `{{3}}` last visit (0–3).
- Patients who asked not to be messaged are **not** filtered out automatically. Leave them out with the filters, or stop the campaign.

Tables: `healthcare_campaigns`, `healthcare_campaign_recipients`. Routes: `GET/POST/PATCH/DELETE /healthcare/campaigns`,
`POST /healthcare/campaigns/preview`, `POST /healthcare/campaigns/send`, `GET /healthcare/campaigns/recipients?id=`.

## 🛍️ Shop

The dashboard adds `&ecom=1` to the Healthcare frame when `ecom_enabled` is Yes. The Shop tab then shows product and order counts,
the first products, and the latest orders, from the existing `/ecom/products` and `/ecom/orders` routes. Its buttons open
E-commerce → Products / Orders in the dashboard (a `lv-healthcare` → `navigate` postMessage).
Listing, product details and order management are the existing E-commerce module.

## Setting up a new hospital account (CRM ID)

1. Create the account through the normal signup / provisioning flow. That gives the hospital its own client ID and owner login, and Admin lists it.
2. Settings → 🧩 Modules: switch on **Healthcare** and, if they sell medicines or products, **E-commerce**.
3. Team → User Management: invite front desk, doctors and marketing staff with the right role, so each person has their own login.
4. Healthcare → Directory / Services / Schedules: add departments, doctors, services (with each one's follow-up interval) and working hours.
5. Healthcare → Follow-ups: switch on, set 30 or 40 days, and add the approved follow-up template once Meta approves it.

## Tests

- `node --test healthcare-recall.test.js`, run from `cloudflare-worker`.
- `npx playwright test tests/healthcare-growth.spec.js tests/healthcare-appt-edit.spec.js`, run from `frontend`.
