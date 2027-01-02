// A tapped WhatsApp button arrives as its title only; engineTapResolve maps it back to the value the
// button was sent with, even when another message was logged after the menu (Couplo, Dec 2026: a
// tap on "Affordable (₹650+)" stayed plain text and the fabric menu was sent again).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { engineTapResolve } from './worker.js';

const MENU={ role: 'assistant', content: '🍼 Custom Baby Set — Fabric Selection', options: [
  { title: 'Affordable (₹650+)', value: 'BABY_QUALITY_AFFORDABLE' },
  { title: 'Premium (₹899+)', value: 'BABY_QUALITY_PREMIUM' },
  { title: 'Cancel ❌', value: 'BABY_CANCEL' },
] };

test('a tap on the last bot menu resolves to its value', () => {
  assert.equal(engineTapResolve([MENU], 'Affordable (₹650+)'), 'BABY_QUALITY_AFFORDABLE');
});

test('a tap still resolves when other messages were logged after the menu', () => {
  const history=[MENU,
    { role: 'assistant', by: 'agent', content: 'Please Browse our Catalog' },
    { role: 'assistant', content: 'Any questions? Just ask 😊' }];
  assert.equal(engineTapResolve(history, 'Premium (₹899+)'), 'BABY_QUALITY_PREMIUM');
});

test('the newest menu wins when two menus share a title', () => {
  const older={ role: 'assistant', content: 'old', options: [{ title: 'Book now', value: 'OLD' }] };
  const newer={ role: 'assistant', content: 'new', options: [{ title: 'Book now', value: 'NEW' }] };
  assert.equal(engineTapResolve([older, { role: 'user', content: 'hi' }, newer], 'Book now'), 'NEW');
});

test('typed text, unknown titles and title==value give nothing to replace', () => {
  assert.equal(engineTapResolve([MENU], 'is it soft?'), '');
  assert.equal(engineTapResolve([{ role: 'assistant', options: [{ title: 'Umrah Visa package', value: 'Umrah Visa package' }] }], 'Umrah Visa package'), '');
  assert.equal(engineTapResolve([], 'Affordable (₹650+)'), '');
  assert.equal(engineTapResolve(null, 'x'), '');
});

test('Unicode forms of the same visible title still match (NFC)', () => {
  const nfd='Café menu', nfc='Café menu';
  assert.equal(engineTapResolve([{ role: 'assistant', options: [{ title: nfd, value: 'CAFE' }] }], nfc), 'CAFE');
});
