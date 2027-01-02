// Healthcare growth (healthcare-growth.js): patient memory, recall audiences and the dashboard.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hcPhoneKey, hcApptValue, hcPatientProfile, hcMemoryLine, hcRecallAudience, hcAttribution, hcDashboard, hcAddMonths,
  hcGroupByPatient, hcLastWeek, hcDigestLines } from './healthcare-growth.js';

let n=0;
const A=(o={})=>({id:++n, patient_name:'Rahul Nair', patient_phone:'+971501234567', doctor_id:1, doctor_name:'Dr Asha', service_id:10,
  service_name:'Dental check-up', service_price:200, doctor_fee:150, appointment_date:'2026-11-10', start_time:'10:00', status:'completed',
  source:'dashboard', created_at:'2026-11-01T08:00:00Z', ...o});

test('phones in any format are the same patient; a visit is worth the service price, else the fee', ()=>{
  assert.equal(hcPhoneKey('+971 50 123 4567'), hcPhoneKey('0501234567'));
  assert.equal(hcApptValue({service_price:200, doctor_fee:150}), 200);
  assert.equal(hcApptValue({service_price:0, doctor_fee:150}), 150);
  assert.equal(hcApptValue({}), 0);
  assert.equal(hcGroupByPatient([A(), A({patient_phone:'0501234567'}), A({patient_phone:'971559999999'})]).size, 2);
});

test('patient memory: visits, usual doctor, last visit, next appointment', ()=>{
  const p=hcPatientProfile([
    A({appointment_date:'2026-01-05', doctor_name:'Dr Omar'}),
    A({appointment_date:'2026-05-05'}),
    A({appointment_date:'2026-09-05'}),
    A({appointment_date:'2026-10-05', status:'no_show'}),
    A({appointment_date:'2026-12-20', start_time:'09:30', status:'requested'}),
  ], '2026-12-05');
  assert.equal(p.visits, 3); assert.equal(p.no_shows, 1); assert.equal(p.bookings, 5);
  assert.equal(p.usual_doctor, 'Dr Asha');
  assert.deepEqual(p.last_visit, {date:'2026-09-05', doctor:'Dr Asha', service:'Dental check-up'});
  assert.equal(p.next.date, '2026-12-20'); assert.equal(p.next.time, '09:30');
  assert.equal(p.value, 600); assert.equal(p.first_visit, '2026-01-05');
  const line=hcMemoryLine(p, {language:'Malayalam'});
  assert.match(line, /Usual doctor: Dr Asha\./);
  assert.match(line, /Upcoming appointment: 2026-12-20 at 09:30 with Dr Asha/);
  assert.match(line, /Preferred language: Malayalam/);
  assert.match(line, /never infer anything medical/);
  assert.equal(hcMemoryLine(hcPatientProfile([], '2026-12-05')), '');
});

test('recall audience: due by months, not too old, no upcoming visit, opt-outs and cool-downs respected', ()=>{
  const today='2026-12-05';
  const appts=[
    A({patient_phone:'971500000001', appointment_date:'2026-05-01'}),                       // due (7 months)
    A({patient_phone:'971500000002', appointment_date:'2026-10-01'}),                       // too recent
    A({patient_phone:'971500000003', appointment_date:'2024-01-01'}),                       // lost (> 18 months)
    A({patient_phone:'971500000004', appointment_date:'2026-04-01'}),
    A({patient_phone:'971500000004', appointment_date:'2026-12-15', status:'confirmed'}),    // booked already
    A({patient_phone:'971500000005', appointment_date:'2026-03-01'}),                       // opted out
    A({patient_phone:'971500000006', appointment_date:'2026-02-01'}),                       // recalled by this campaign
    A({patient_phone:'971500000007', appointment_date:'2026-02-01'}),                       // another recall 3 days ago
    A({patient_phone:'971500000008', appointment_date:'2026-02-01', service_id:11}),        // other service
    A({patient_phone:'971500000009', appointment_date:'2026-01-01', status:'no_show'}),     // never completed
  ];
  const r=hcRecallAudience({appts, today, campaign:{id:1, months:6, service_id:10},
    optouts:new Set([hcPhoneKey('971500000005')]),
    sends:[{campaign_id:1, phone:'971500000006', sent_at:'2026-08-01T10:00:00Z'}, {campaign_id:2, phone:'971500000007', sent_at:'2026-12-02T10:00:00Z'}]});
  assert.deepEqual(r.map(x=>x.phone), [hcPhoneKey('971500000001')]);
  assert.equal(r[0].last_visit, '2026-05-01');
  // Any-service campaign picks up the other-service patient too.
  const any=hcRecallAudience({appts, today, campaign:{id:3, months:6}, optouts:new Set(), sends:[]});
  assert.ok(any.some(x=>x.phone===hcPhoneKey('971500000008')));
  assert.equal(hcAddMonths('2026-03-31', -1), '2026-02-28');
});

test('attribution: a "Book now" or a WhatsApp cancellation up to 14 days before a booking', ()=>{
  const appts=[
    A({id:101, created_at:'2026-11-05T10:00:00Z'}),
    A({id:102, created_at:'2026-11-30T10:00:00Z'}),
    A({id:103, patient_phone:'971559999999', created_at:'2026-11-05T10:00:00Z'}),
    A({id:104, patient_phone:'971558888888', created_at:'2026-11-06T10:00:00Z'}),
  ];
  const events=[
    {phone:'971501234567', kind:'followup', ref_id:1, action:'book', at:'2026-11-04T09:00:00Z'},
    {phone:'971501234567', kind:'recall', ref_id:2, action:'book', at:'2026-11-04T10:00:00Z'},
    {phone:'971559999999', kind:'recall', ref_id:3, action:'no', at:'2026-11-04T10:00:00Z'},
    {phone:'971558888888', kind:'reminder', ref_id:90, action:'cancel', at:'2026-11-05T10:00:00Z'},
  ];
  const m=hcAttribution(appts, events);
  assert.equal(m.get(101), 'recall');   // recall wins over follow-up
  assert.equal(m.has(102), false);      // more than 14 days later
  assert.equal(m.has(103), false);      // said "not now"
  assert.equal(m.get(104), 'rebook');
});

test('dashboard: revenue, WhatsApp revenue counted once, kept by reminders, no-show rate, comparison', ()=>{
  const appts=[
    A({id:1, appointment_date:'2026-12-01', source:'whatsapp'}),
    A({id:2, appointment_date:'2026-12-02', created_at:'2026-11-25T10:00:00Z', patient_phone:'971500000002', service_price:0, doctor_fee:150}),
    A({id:3, appointment_date:'2026-12-03', status:'no_show', patient_phone:'971500000003'}),
    A({id:4, appointment_date:'2026-12-04', patient_phone:'971500000004', service_name:'Cleaning', service_price:300}),
    A({id:5, appointment_date:'2026-12-10', status:'confirmed', patient_phone:'971500000005'}),
    A({id:6, appointment_date:'2026-11-20', patient_phone:'971500000002'}),                       // previous period
    A({id:7, appointment_date:'2025-01-01', patient_phone:'971500000004'}),                       // returning patient
  ];
  const events=[
    {phone:'971500000002', kind:'recall', ref_id:5, action:'sent', at:'2026-11-24T10:00:00Z'},
    {phone:'971500000002', kind:'recall', ref_id:5, action:'book', at:'2026-11-24T11:00:00Z'},
    {phone:'971500000004', kind:'reminder', ref_id:4, action:'sent', at:'2026-12-03T10:00:00Z'},
    {phone:'971500000004', kind:'reminder', ref_id:4, action:'confirm', at:'2026-12-03T11:00:00Z'},
    {phone:'971501234567', kind:'rating', ref_id:1, action:'5', at:'2026-12-01T12:00:00Z'},
    {phone:'971500000004', kind:'rating', ref_id:4, action:'2', at:'2026-12-04T12:00:00Z'},
  ];
  const d=hcDashboard({appts, events, from:'2026-12-01', to:'2026-12-31'});
  assert.equal(d.bookings.total, 5); assert.equal(d.bookings.completed, 3); assert.equal(d.bookings.whatsapp, 1);
  assert.equal(d.bookings.no_show_rate, 25);
  assert.equal(d.revenue.completed, 650);
  assert.equal(d.revenue.whatsapp, 350);          // WhatsApp booking 200 + recall booking 150
  assert.equal(d.bot.recall_booked, 1); assert.equal(d.bot.recall_value, 150);
  assert.equal(d.bot.confirmed, 1); assert.equal(d.bot.kept, 1); assert.equal(d.bot.kept_value, 300);
  assert.equal(d.bot.reminders_sent, 1); assert.equal(d.bot.recall_sent, 0); // sent in November
  assert.deepEqual(d.ratings, {count:2, average:3.5, low:1});
  assert.equal(d.patients.seen, 3); assert.equal(d.patients.returning, 2); assert.equal(d.patients.new, 1);
  assert.equal(d.previous.revenue.completed, 200);
  assert.equal(d.previous_period.from, '2026-11-01');
  assert.equal(d.daily.length, 31); assert.equal(d.daily[3].value, 300);
  assert.deepEqual(d.top_services, [{name:'Dental check-up', visits:2, value:350}, {name:'Cleaning', visits:1, value:300}]);
  assert.equal(d.currency, 'AED');
});

test('review routing counts: asked, rated, 4–5 stars, Google links sent and opened', ()=>{
  const events=[
    {phone:'971501234567', kind:'rating_ask', ref_id:1, action:'sent', at:'2026-12-01T10:00:00Z'},
    {phone:'971501234567', kind:'rating', ref_id:1, action:'5', at:'2026-12-01T11:00:00Z'},
    {phone:'971501234567', kind:'review', ref_id:1, action:'link', at:'2026-12-01T11:00:00Z'},
    {phone:'971501234567', kind:'review', ref_id:1, action:'click', at:'2026-12-01T11:05:00Z'},
    {phone:'971500000002', kind:'rating_ask', ref_id:2, action:'sent', at:'2026-12-02T10:00:00Z'},
    {phone:'971500000002', kind:'rating', ref_id:2, action:'2', at:'2026-12-02T11:00:00Z'},
    {phone:'971500000003', kind:'rating_ask', ref_id:3, action:'sent', at:'2026-11-20T10:00:00Z'},
  ];
  const d=hcDashboard({appts:[A({appointment_date:'2026-12-01'})], events, from:'2026-12-01', to:'2026-12-31'});
  assert.deepEqual(d.reviews, {asked:2, rated:2, high:1, link_sent:1, clicks:1});
  assert.equal(d.previous.reviews.asked, 1);
});

test('last week is Monday to Sunday before the clinic\'s today', ()=>{
  assert.deepEqual(hcLastWeek('2026-12-07'), {from:'2026-11-30', to:'2026-12-06', this_monday:'2026-12-07'}); // a Monday
  assert.deepEqual(hcLastWeek('2026-12-06'), {from:'2026-11-23', to:'2026-11-29', this_monday:'2026-11-30'}); // a Sunday
  assert.equal(hcLastWeek('nope'), null);
});

test('owner digest lines: money, change vs the week before, bookings, ratings and reviews, handovers', ()=>{
  const appts=[
    A({id:1, appointment_date:'2026-11-30', source:'whatsapp'}),
    A({id:2, appointment_date:'2026-12-01', patient_phone:'971500000002', service_name:'Cleaning', service_price:300}),
    A({id:3, appointment_date:'2026-12-02', status:'no_show', patient_phone:'971500000003'}),
    A({id:4, appointment_date:'2026-11-24', source:'whatsapp', service_price:100}),
  ];
  const events=[
    {phone:'971501234567', kind:'rating', ref_id:1, action:'5', at:'2026-11-30T12:00:00Z'},
    {phone:'971501234567', kind:'review', ref_id:1, action:'link', at:'2026-11-30T12:00:00Z'},
    {phone:'971500000002', kind:'rating', ref_id:2, action:'3', at:'2026-12-01T12:00:00Z'},
  ];
  const d=hcDashboard({appts, events, from:'2026-11-30', to:'2026-12-06'});
  const lines=hcDigestLines(d, {clinic:'Sahara Medical Centre', handovers:{total:4, open_now:1, avg_claim_minutes:7}});
  assert.equal(lines[0], '📊 Sahara Medical Centre — last week (30 Nov – 6 Dec)');
  assert.equal(lines[1], '💰 Earned through WhatsApp: AED 200 (▲ 100% vs the week before)');
  assert.equal(lines[2], '✅ Completed visits: 2 · AED 500');
  assert.equal(lines[3], '📅 Bookings: 3 (1 on WhatsApp) · no-shows: 1 (33%)');
  assert.ok(lines.includes('⭐ Rating 4 from 2 patients · 1 sent to Google, 0 opened the link · 1 low (team to follow up)'));
  assert.ok(lines.includes('🙋 Handovers to staff: 4 · avg 7 min to pick up · 1 still open'));
  assert.ok(lines.includes('🏆 Top service: Cleaning (1 visit)'));
  // A quiet week still reads well.
  const quiet=hcDigestLines(hcDashboard({appts:[], events:[], from:'2026-11-30', to:'2026-12-06'}));
  assert.deepEqual(quiet, ['📊 last week (30 Nov – 6 Dec)', '💰 Earned through WhatsApp: AED 0', '✅ Completed visits: 0 · AED 0', '📅 Bookings: 0 (0 on WhatsApp) · no-shows: 0 (0%)']);
});
