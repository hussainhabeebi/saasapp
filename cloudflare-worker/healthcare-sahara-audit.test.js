// Sahara fixes from the inbox review (Dec 2026): staff / partner contacts and auto-replies get no
// bot, questions are answered before any intake, no question twice, reschedule / cancel go to the
// team, jobs get the jobs email, button codes never show as the customer's words, and reminders
// only go out for a settled booking.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { saharaDecide, saharaStaffOrPartner, saharaIsAutoReply, saharaIsQuestion, saharaQuestionTopic, saharaChangeRequest,
  saharaPayloadLabel, saharaReminderBlock, saharaPromptRules, saharaText, saharaClassify, saharaParseTime } from './healthcare-sahara.js';

const now=new Date('2026-11-22T08:00:00Z');
const step=(text, ctx={}, o={})=>saharaDecide({text, ctx, now, ...o});

test('doctors, partner clinics / labs, insurance contacts and the clinic\'s own number are not patients', ()=>{
  assert.equal(saharaStaffOrPartner({senderName:'Dr. Jubila'}), 'partner_name');
  assert.equal(saharaStaffOrPartner({senderName:'Dr Muhammad'}), 'partner_name');
  assert.equal(saharaStaffOrPartner({senderName:'Class Medical Centre'}), 'partner_name');
  assert.equal(saharaStaffOrPartner({senderName:'Daman Claims'}), 'partner_name');
  assert.equal(saharaStaffOrPartner({senderName:'Sahara', clinicName:'Sahara Medical Centre'}), 'own_number');
  assert.equal(saharaStaffOrPartner({senderName:'Sahara Banu', clinicName:'Sahara Medical Centre'}), '');
  assert.equal(saharaStaffOrPartner({phone:'+971 50 111 2233', staffPhones:'0501112233, 0559990000'}), 'staff_number');
  assert.equal(saharaStaffOrPartner({text:'please follow up with this patient'}), 'staff_message');
  assert.equal(saharaStaffOrPartner({text:'Claim form attached for Mr Ali'}), 'staff_message');
  // Ordinary patients.
  assert.equal(saharaStaffOrPartner({senderName:'Rimsha', text:'I need a doctor today'}), '');
  assert.equal(saharaStaffOrPartner({senderName:'Drew Smith', text:'hi'}), '');
});

test('another business\'s auto-reply gets nothing back (no bot-to-bot loop)', ()=>{
  assert.equal(saharaIsAutoReply('Grazie per averci contattato! Le risponderemo al più presto.'), true);
  assert.equal(saharaIsAutoReply('Thank you for contacting Bella Clinic. Our office hours are 9-5.'), true);
  assert.equal(saharaIsAutoReply('This is an automated message'), true);
  assert.equal(saharaIsAutoReply('thank you for contacting sahara, I need an appointment'), false);
  assert.equal(saharaIsAutoReply('hi'), false);
  const a=step('Grazie per averci contattato!');
  assert.equal(a.type, 'quiet'); assert.equal(a.reason, 'auto_reply');
});

test('a question is answered first — no language buttons, no menu, no form', ()=>{
  for(const q of ['How much is the consultation?', 'doctor timings', 'do you have ENT?', 'sick leave price', 'where is the clinic, is there parking?'])
    assert.equal(saharaIsQuestion(q), true, q);
  assert.equal(saharaQuestionTopic('how much is a GP consultation'), 'price');
  assert.equal(saharaQuestionTopic('sick leave'), 'sick_leave');
  assert.equal(saharaQuestionTopic('parking available?'), 'location');
  assert.equal(saharaIsQuestion('Ali Imran'), false);
  assert.equal(saharaIsQuestion('14/03/1990'), false);
  // First message.
  const a=step('How much is the consultation?');
  assert.equal(a.type, 'pass'); assert.equal(a.patch.stage, 'q');
  // Sick leave is a patient question, not an HR matter.
  assert.notEqual(saharaClassify('sick leave cost'), 'hr');
  // After the answer, "book please" starts the booking steps; another question is answered again.
  const b=step('ok book please', {stage:'q', lang:'en'});
  assert.equal(b.key, 'ask_patient_type'); assert.equal(b.patch.category, 'patient');
  assert.equal(step('and the doctor timings?', {stage:'q', lang:'en'}).type, 'pass');
  // In the middle of the steps: the question is answered, the step's question may be asked once more.
  const c=step('what is the fee?', {stage:'p_type', lang:'en', last_ask:'ptype'});
  assert.equal(c.type, 'pass'); assert.equal(c.patch.last_ask, '');
  assert.equal(step('is there parking?', {stage:'p_consent', lang:'en', last_ask:'consent'}).type, 'pass');
  assert.equal(step('what are your timings?', {stage:'p_name', lang:'en', last_ask:'name'}).type, 'pass');
});

test('"Book for 6:30 pm" as a first message goes straight to booking, with the time noted', ()=>{
  const a=step('Book for 6:30 pm');
  assert.equal(a.key, 'ask_patient_type'); assert.equal(a.patch.pref_time, 'Book for 6:30 pm');
  // A greeting still gets the language buttons.
  assert.equal(step('hi').key, 'greeting');
});

test('never the same question twice: "Are you a new patient?" and the consent go to the team the second time', ()=>{
  const a=step('hmm', {stage:'p_type', lang:'en', last_ask:'ptype'});
  assert.equal(a.type, 'handover'); assert.equal(a.card.reason, 'no_answer');
  const b=step('maybe later', {stage:'p_consent', lang:'en', last_ask:'consent'});
  assert.equal(b.type, 'handover');
});

test('a weekday at the date-of-birth step is the visit day, not "Sorry, I could not read that date"', ()=>{
  assert.ok(saharaParseTime('Thursday'));
  assert.ok(saharaParseTime('next sunday morning'));
  const a=step('Thursday', {stage:'p_dob', lang:'en', name:'Ali Imran'});
  assert.equal(a.lead, 'noted_time'); assert.notEqual(a.key, 'ask_dob_again');
  // A name sent at the date step is not "Sorry, I could not read that date" either.
  assert.notEqual(step('Fatima Noor', {stage:'p_dob', lang:'en', name:'Ali Imran'}).key, 'ask_dob_again');
});

test('job seekers get the jobs email — never "the patient\'s full name"', ()=>{
  const facts={jobs_email:'info@saharamedicalcentre.ae'};
  const a=step('any vacancy for nurse?', {}, {facts});
  assert.equal(a.key, 'job_email'); assert.equal(a.patch.stage, 'closed');
  assert.match(saharaText('job_email', 'en', a.vars), /info@saharamedicalcentre\.ae/);
  // In the middle of the patient steps too.
  const b=step('I am looking for a job, here is my CV', {stage:'p_name', lang:'en', last_ask:'name'}, {facts});
  assert.equal(b.key, 'job_email');
  // Without a jobs email: the non-patient path (name + purpose), still not the patient's name.
  const c=step('I am looking for a job as receptionist', {stage:'p_name', lang:'en'});
  assert.equal(c.key, 'np_intro');
});

test('reschedule / cancel typed in the chat → the front desk, with the details', ()=>{
  assert.equal(saharaChangeRequest('RESCHEDULE'), 'reschedule');
  assert.equal(saharaChangeRequest('can I change my appointment to tomorrow'), 'reschedule');
  assert.equal(saharaChangeRequest('please cancel my appointment'), 'cancel');
  assert.equal(saharaChangeRequest('I want to book'), '');
  const a=step('RESCHEDULE', {stage:'p_ready', lang:'en', category:'patient', name:'Rimsha'});
  assert.equal(a.type, 'handover'); assert.equal(a.key, 'handover_change'); assert.equal(a.card.reason, 'reschedule');
  assert.equal(a.patch.purpose, 'RESCHEDULE'); assert.equal(a.patch.name, 'Rimsha');
  assert.equal(step('please cancel my appointment').card.reason, 'cancel');
});

test('a language typed after the tap is not a new message to answer; another language repeats the question in it', ()=>{
  const a=step('English', {stage:'who', lang:'en', last_ask:'who', last_key:'who'});
  assert.equal(a.type, 'quiet'); assert.equal(a.reason, 'same_language');
  const b=step('العربية', {stage:'p_type', lang:'en', last_ask:'ptype', last_key:'ask_patient_type'});
  assert.equal(b.type, 'reply'); assert.equal(b.key, 'ask_patient_type'); assert.equal(b.lang, 'ar'); assert.equal(b.options.length, 2);
});

test('button codes show as their titles in Chats', ()=>{
  assert.equal(saharaPayloadLabel('SAHARA_LANG:en'), 'English');
  assert.equal(saharaPayloadLabel('SAHARA_PT:new'), 'New patient');
  assert.equal(saharaPayloadLabel('SAHARA_CONSENT:yes'), 'I agree');
  assert.equal(saharaPayloadLabel('SAHARA_WHO:lab'), 'Lab Test / Reports');
  assert.equal(saharaPayloadLabel('SAHARA_APPT:reminder:confirm:12'), '✅ Confirm');
  assert.equal(saharaPayloadLabel('SAHARA_PAY:cash', 'ar'), 'نقداً / بطاقة');
  assert.equal(saharaPayloadLabel('hello'), 'hello');
});

test('reminders only for a settled booking: confirmed (or staff-made), in opening hours, one booking per slot', ()=>{
  const row={id:1, status:'confirmed', source:'whatsapp', appointment_date:'2026-12-10', start_time:'20:00'};
  assert.equal(saharaReminderBlock(row, []), '');
  assert.equal(saharaReminderBlock({...row, status:'requested'}, []), 'not_confirmed');
  assert.equal(saharaReminderBlock({...row, status:'requested', source:'dashboard'}, []), '');
  assert.equal(saharaReminderBlock({...row, start_time:'23:30'}, []), 'outside_hours');
  assert.equal(saharaReminderBlock({...row, start_time:'22:05'}, [], {office_open:'08:00', office_close:'22:00'}), 'outside_hours');
  // Two bookings for the same slot (Dr. Jubila and Dr. Anwar) → no reminder until one is kept.
  assert.equal(saharaReminderBlock(row, [{id:2, status:'requested', appointment_date:'2026-12-10', start_time:'20:00:00'}]), 'duplicate_slot');
  assert.equal(saharaReminderBlock(row, [{id:2, status:'cancelled', appointment_date:'2026-12-10', start_time:'20:00'}]), '');
});

test('handover promise: no "10 minutes", the real closing time; the AI answers first and never sells', ()=>{
  const eta=saharaText('eta_soon', 'en', {mins:10, close:'11:00 PM'});
  assert.doesNotMatch(eta, /minutes/); assert.match(eta, /11:00 PM/);
  assert.match(saharaText('np_thanks', 'en', {eta:'shortly'}), /shortly/);
  assert.doesNotMatch(saharaText('np_thanks', 'en', {eta:'x'}), /office hours/);
  const rules=saharaPromptRules('en', {office_open:'08:00', office_close:'23:00', jobs_email:'info@saharamedicalcentre.ae'});
  assert.match(rules, /ANSWER THE QUESTION FIRST/); assert.match(rules, /8:00 AM – 11:00 PM/);
  assert.match(rules, /info@saharamedicalcentre\.ae/); assert.match(rules, /Never ask the same question twice/);
});

test('while staff are talking the bot sends nothing — not even the next detail question', ()=>{
  const staff={active:true, text:'your appointment is at 9:30 pm with Dr Anwar', agent:'Reception'};
  assert.equal(step('ok', {stage:'p_consent', lang:'en'}, {staff}).type, 'quiet');
  const a=step('24/05/1989', {stage:'p_dob', lang:'en', name:'Rimsha'}, {staff});
  assert.equal(a.type, 'quiet'); assert.equal(a.patch.dob, '1989-05-24');
});
