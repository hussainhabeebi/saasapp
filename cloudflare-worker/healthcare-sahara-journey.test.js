// Sahara patient journey (healthcare-sahara.js): reminder / no-show / follow-up replies.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { saharaJourneyReply, saharaJourneyOptions, saharaApptDetail, saharaSamePhone, saharaTemplateParam, saharaText,
  SAHARA_TEXT } from './healthcare-sahara.js';

const now=new Date('2026-12-05T08:00:00Z');
const pending=(kind, extra={})=>({journey:{kind, id:12, at:'2026-12-05T06:00:00Z'}, ...extra});

test('reminder buttons carry the appointment and fit WhatsApp\'s 20-character titles', ()=>{
  for(const lang of ['en','ar']){
    const o=saharaJourneyOptions('reminder', 12, lang);
    assert.deepEqual(o.map(x=>x.value), ['SAHARA_APPT:reminder:confirm:12','SAHARA_APPT:reminder:reschedule:12','SAHARA_APPT:reminder:cancel:12']);
    for(const x of o) assert.ok([...x.title].length<=20, x.title);
  }
  assert.deepEqual(saharaJourneyOptions('followup', 3).map(x=>x.value), ['SAHARA_APPT:followup:book:3','SAHARA_APPT:followup:no:3']);
});

test('a button tap is read whatever the step; a wrong action for the kind is ignored', ()=>{
  assert.deepEqual(saharaJourneyReply('SAHARA_APPT:reminder:cancel:7', {stage:'p_pay'}, now), {kind:'reminder', action:'cancel', id:7});
  assert.deepEqual(saharaJourneyReply('SAHARA_APPT:noshow:book:9', {}, now), {kind:'noshow', action:'book', id:9});
  assert.equal(saharaJourneyReply('SAHARA_APPT:noshow:cancel:9', {}, now), null);
});

test('typed answers count only while a message waits, for 48 hours, outside another step', ()=>{
  assert.deepEqual(saharaJourneyReply('Confirm', pending('reminder'), now), {kind:'reminder', action:'confirm', id:12});
  assert.deepEqual(saharaJourneyReply('I can\'t come', pending('reminder'), now), {kind:'reminder', action:'cancel', id:12});
  assert.deepEqual(saharaJourneyReply('إلغاء', pending('reminder'), now), {kind:'reminder', action:'cancel', id:12});
  assert.deepEqual(saharaJourneyReply('change the time', pending('reminder', {stage:'p_ready'}), now), {kind:'reminder', action:'reschedule', id:12});
  assert.deepEqual(saharaJourneyReply('yes please', pending('followup'), now), {kind:'followup', action:'book', id:12});
  assert.deepEqual(saharaJourneyReply('not now', pending('noshow'), now), {kind:'noshow', action:'no', id:12});
  // No waiting message, too old, mid-flow, or not an answer.
  assert.equal(saharaJourneyReply('yes', {}, now), null);
  assert.equal(saharaJourneyReply('yes', {journey:{kind:'reminder', id:12, at:'2026-12-02T06:00:00Z'}}, now), null);
  assert.equal(saharaJourneyReply('yes', pending('reminder', {stage:'p_consent'}), now), null);
  assert.equal(saharaJourneyReply('which doctor is on Friday?', pending('reminder'), now), null);
});

test('journey copy: details, names and template-safe text', ()=>{
  const row={doctor_name:'Dr Asha', service_name:'Dental check-up'};
  assert.equal(saharaApptDetail(row, 'en'), ' with Dr Asha (Dental check-up)');
  assert.equal(saharaApptDetail({}, 'en'), '');
  assert.equal(saharaText('reminder_24h', 'en', {name:'Rahul', date:'Sun, 6 Dec 2026', time:'10:00 AM', detail:saharaApptDetail(row)}),
    'Hi, Rahul 👋 A reminder of your appointment at Sahara Medical Centre tomorrow, Sun, 6 Dec 2026 at 10:00 AM with Dr Asha (Dental check-up). Will you be able to come?');
  assert.match(saharaText('followup', 'en', {name:'', detail:'', note:''}), /^Hi 👋 It's time for your follow-up review at Sahara Medical Centre\. Would you/);
  assert.doesNotMatch(saharaText('lab_ready', 'en', {pickup:'x'}), /result is|your result/i);
  assert.equal(saharaTemplateParam('a\n\nb    c\t'), 'a b c');
  for(const k of Object.keys(SAHARA_TEXT.en.journey_btn)) assert.ok(SAHARA_TEXT.ar.journey_btn[k], k);
  for(const k of ['reminder_24h','reminder_2h','appt_confirmed','appt_cancelled','appt_reschedule','appt_gone','noshow','followup','book_yes','book_no','lab_ready','lab_pickup'])
    assert.ok(SAHARA_TEXT.ar[k], k);
});

test('the same patient across number formats', ()=>{
  assert.equal(saharaSamePhone('+971 50 123 4567', '0501234567'), true);
  assert.equal(saharaSamePhone('971501234567', '971501234568'), false);
  assert.equal(saharaSamePhone('', '971501234567'), false);
});
