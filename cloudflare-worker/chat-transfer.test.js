import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ctDigits, ctValidNumber, ctAlertText, ctCustomerText, ctWaLink } from './chat-transfer.js';

test('numbers: digits, 00 prefix, length', ()=>{
  assert.equal(ctDigits('+91 98470 12345'), '919847012345');
  assert.equal(ctDigits('0091-9847012345'), '919847012345');
  assert.equal(ctValidNumber('+91 98470 12345'), true);
  assert.equal(ctValidNumber('12345'), false);
  assert.equal(ctWaLink('+91 98470 12345','hi there'), 'https://wa.me/919847012345?text=hi%20there');
});

test('alert to the new number: customer, link, trip, status, note', ()=>{
  const t=ctAlertText({customerName:'Asha Rao', customerPhone:'919800000001', destination:'Kashmir', status:'Quote sent', note:'Wants Triple sharing', by:'Anu', business:'KMC', toName:'Rahul'});
  assert.match(t, /transferred to you by Anu/);
  assert.match(t, /👤 Asha Rao \(\+919800000001\)/);
  assert.match(t, /🧳 Kashmir/); assert.match(t, /📌 Quote sent/); assert.match(t, /📝 Wants Triple sharing/);
  assert.match(t, /https:\/\/wa\.me\/919800000001\?text=Hi%20Asha%2C%20this%20is%20Rahul%20from%20KMC/);
  assert.doesNotMatch(ctAlertText({customerName:'Asha'}), /undefined|wa\.me/);
});

test('customer message: who takes over and their wa.me link', ()=>{
  const t=ctCustomerText({customerName:'Asha Rao', toName:'Rahul', toPhone:'+91 90000 11111', destination:'Kashmir', business:'KMC'});
  assert.match(t, /^Hi Asha 😊/);
  assert.match(t, /\*Rahul\* from our team will take care of your \*Kashmir\* enquiry from here on WhatsApp \*\+919000011111\*/);
  assert.match(t, /👉 https:\/\/wa\.me\/919000011111\?text=/);
  assert.match(ctCustomerText({toPhone:'919000011111'}), /^Hi 😊\n\nOur colleague from our team/);
});
