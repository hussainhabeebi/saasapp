// Package booking link: a package with its own online booking page gets a direct ✅ Book Now
// button on WhatsApp instead of the date / travellers / name questions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { taPackageBookingUrl, taPackageBookingCta } from './travel-itinerary.js';

test('only a full http(s) link counts as a booking link', () => {
  assert.equal(taPackageBookingUrl({ booking_url: ' https://agency.com/book/dubai-5n ' }), 'https://agency.com/book/dubai-5n');
  assert.equal(taPackageBookingUrl({ booking_url: 'http://agency.com/b?id=7' }), 'http://agency.com/b?id=7');
  assert.equal(taPackageBookingUrl({ booking_url: 'agency.com/book' }), '');
  assert.equal(taPackageBookingUrl({ booking_url: 'javascript:alert(1)' }), '');
  assert.equal(taPackageBookingUrl({ booking_url: 'https://agency.com/a b' }), '');
  assert.equal(taPackageBookingUrl({}), '');
  assert.equal(taPackageBookingUrl(null), '');
});

test('the Book Now button names the package and fits WhatsApp limits', () => {
  const cta = taPackageBookingCta({ name: 'Dubai 5N City Tour' });
  assert.match(cta.text, /Dubai 5N City Tour/);
  assert.ok(cta.text.length <= 1024);
  assert.equal(cta.button, 'Book Now');
  assert.ok(cta.button.length <= 20);
});
