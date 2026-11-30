import test from 'node:test';
import assert from 'node:assert/strict';
import { waTemplateRecipient } from './worker.js';

test('local numbers get the default country code', () => {
  assert.equal(waTemplateRecipient('98765 43210', '91'), '919876543210');
  assert.equal(waTemplateRecipient('098765 43210', '91'), '919876543210');
});
test('numbers that already carry a country code are kept', () => {
  assert.equal(waTemplateRecipient('+91 98765 43210', '91'), '919876543210');
  assert.equal(waTemplateRecipient('919876543210', '91'), '919876543210');
  assert.equal(waTemplateRecipient('0091 9876543210', '91'), '919876543210');
  assert.equal(waTemplateRecipient('+1 415 555 0100', '91'), '14155550100');
  assert.equal(waTemplateRecipient('971501234567', '91'), '971501234567');
});
test('junk is rejected', () => {
  assert.equal(waTemplateRecipient('abc', '91'), '');
  assert.equal(waTemplateRecipient('', '91'), '');
  assert.equal(waTemplateRecipient('12345', '91'), '');
});
