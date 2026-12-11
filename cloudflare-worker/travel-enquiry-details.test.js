// After "✅ Book Now" the bot asks for date, travellers and name. The answer is read directly and
// confirmed with the package — never "Is this for the Goa package?" and the same questions again
// (Nanthana Tours, Dec 2026).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { taParseEnquiryDetails, taOpenEnquiry, taEnquiryReply } from './worker.js';

const NOW=new Date('2026-12-11T00:00:00Z');
const ASK='👍 Great choice — *DOMESTIC TOUR*.\n\nPlease send:\n• your travel date\n• number of travellers (adults / children)\n• your full name\n\nOur team will confirm availability and the final price here on WhatsApp.';

test('the customer’s filled-in template is read in full', () => {
  const d=taParseEnquiryDetails('• travel date: 17 Dec\n• number of travellers: 1 (adults / children) 1 adult\n• your full name: esha', NOW);
  assert.deepEqual(d, { name: 'Esha', adults: 1, children: 0, date: '2026-12-17' });
});

test('loose answers: counts, dates and names in any order', () => {
  assert.deepEqual(taParseEnquiryDetails('17/12 2 adults 1 child', NOW), { adults: 2, children: 1, date: '2026-12-17' });
  assert.deepEqual(taParseEnquiryDetails('3 people', NOW), { adults: 3 });
  assert.deepEqual(taParseEnquiryDetails('my name is Rahul', NOW), { name: 'Rahul' });
  assert.deepEqual(taParseEnquiryDetails('Esha Thomas', NOW), { name: 'Esha Thomas' });
});

test('a yes or a question carries no details (left to the AI)', () => {
  assert.deepEqual(taParseEnquiryDetails('Yes', NOW), {});
  assert.deepEqual(taParseEnquiryDetails('is hotel included?', NOW), {});
});

test('all details → confirmed with the package, nothing asked again', () => {
  const r=taEnquiryReply('DOMESTIC TOUR', { date: '2026-12-17', adults: 1, children: 0, name: 'Esha' });
  assert.equal(r.done, true);
  assert.match(r.text, /✅ \*DOMESTIC TOUR\*\n📅 Thu, 17 Dec 2026\n👥 1 adult\n👤 Esha/);
  assert.doesNotMatch(r.text, /Please also send|travel date\?|how many/i);
});

test('only what is missing is asked, and the package is kept', () => {
  const r=taEnquiryReply('DOMESTIC TOUR', { date: '2026-12-17' });
  assert.equal(r.done, false);
  assert.match(r.text, /Noted for \*DOMESTIC TOUR\*/);
  assert.match(r.text, /Please also send:\n• number of travellers \(adults \/ children\)\n• your full name$/);
  assert.doesNotMatch(r.text, /• your travel date/);
});

test('the open enquiry is found, follows a partial answer, and closes once confirmed', () => {
  const h=[{ role: 'user', content: 'Book: DOMESTIC TOUR' }, { role: 'assistant', content: ASK }];
  assert.deepEqual(taOpenEnquiry(h), { pkg: 'DOMESTIC TOUR', since: [], askIndex: 1 });
  const partial=taEnquiryReply('DOMESTIC TOUR', { date: '2026-12-17' }).text;
  const h2=[...h, { role: 'user', content: '17 Dec' }, { role: 'assistant', content: partial }];
  assert.equal(taOpenEnquiry(h2).pkg, 'DOMESTIC TOUR');
  const done=taEnquiryReply('DOMESTIC TOUR', { date: '2026-12-17', adults: 1, name: 'Esha' }).text;
  assert.equal(taOpenEnquiry([...h2, { role: 'user', content: '1 adult, Esha' }, { role: 'assistant', content: done }]), null);
  assert.equal(taOpenEnquiry([{ role: 'assistant', content: 'Hello! How can I help?' }]), null);
});
