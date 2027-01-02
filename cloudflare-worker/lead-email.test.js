// ✉️ Email with the enquiry's documents (lead-email.js): type checks, limits, missing files, send and .eml.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { leadEmailSniff, leadEmailKeyValid, leadEmailParse, leadEmailRun, leadEmailBuildEml, leadEmailFileName, LEAD_EMAIL_FILE_MAX } from './lead-email.js';
import { taBuildItineraryPdf } from './travel-itinerary.js';

const enc = s => new TextEncoder().encode(s);
const PDF = enc('%PDF-1.4 hello');
const PNG = new Uint8Array([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 1, 2]);
const JPG = new Uint8Array([0xFF, 0xD8, 0xFF, 0xE0, 1]);
const DOCX = new Uint8Array([0x50, 0x4B, 0x03, 0x04, ...enc('....word/document.xml')]);
const XLSX = new Uint8Array([0x50, 0x4B, 0x03, 0x04, ...enc('....xl/workbook.xml')]);
const K = h => `scdocs/9/e/${h.repeat(32).slice(0, 32)}`;

test('types are told apart by their bytes, not the name', () => {
  assert.equal(leadEmailSniff(PDF, 'x.jpg'), 'pdf');
  assert.equal(leadEmailSniff(PNG, 'x'), 'png');
  assert.equal(leadEmailSniff(JPG, 'x'), 'jpg');
  assert.equal(leadEmailSniff(DOCX, 'Visa.docx'), 'docx');
  assert.equal(leadEmailSniff(XLSX, 'renamed.docx'), '');   // a spreadsheet renamed .docx
  assert.equal(leadEmailSniff(DOCX, 'Visa.zip'), '');
  assert.equal(leadEmailSniff(enc('MZ...'), 'a.pdf'), '');
  assert.equal(leadEmailFileName('Agatti Package.pdf', 'pdf'), 'Agatti-Package.pdf');
  assert.equal(leadEmailFileName('photo.JPEG', 'jpg'), 'photo.jpg');
});

test('only this account\'s enquiry files can be read', () => {
  assert.ok(leadEmailKeyValid(K('a') + '.pdf', 9));
  assert.ok(leadEmailKeyValid(K('b') + '.docx', 9));
  assert.ok(!leadEmailKeyValid(K('a') + '.pdf', 10));
  assert.ok(!leadEmailKeyValid('scdocs/9/' + 'a'.repeat(32) + '.pdf', 9));      // a catalogue file, not an enquiry one
  assert.ok(!leadEmailKeyValid(K('a') + '.exe', 9));
  assert.ok(!leadEmailKeyValid('../' + K('a') + '.pdf', 9));
});

test('the request is checked before anything is read', () => {
  assert.match(leadEmailParse({}).error, /lead_id/);
  assert.match(leadEmailParse({ lead_id: 1, mode: 'send', subject: 'x' }).error, /email address/);
  assert.match(leadEmailParse({ lead_id: 1, mode: 'send', to: 'bad@', subject: 'x' }).error, /not a valid/);
  assert.match(leadEmailParse({ lead_id: 1, mode: 'send', to: 'a@b.co' }).error, /subject/);
  assert.match(leadEmailParse({ lead_id: 1, items: Array(11).fill({ t: 'res', id: 'x' }) }).error, /at most 10/);
  const ok = leadEmailParse({ lead_id: 1, mode: 'eml', to: 'a@b.co; c@d.co', subject: 'Hi', items: [{ t: 'file', key: 'k', name: 'n' }, { t: 'zzz' }] });
  assert.deepEqual(ok.to, ['a@b.co', 'c@d.co']);
  assert.equal(ok.items.length, 1);
  assert.equal(leadEmailParse({ lead_id: 1, mode: 'eml', subject: 'Hi' }).error, undefined);   // a draft may leave "To" for later
});

function deps(over = {}) {
  const sent = [];
  const store = { [K('a') + '.pdf']: { bytes: PDF, name: 'ID-proof.pdf' }, [K('b') + '.png']: { bytes: PNG, name: 'Ticket.png' } };
  return {
    sent,
    loadLead: async id => (id === 5 ? { Id: 5, Name: 'Ravi', ClientId: '9' } : null),
    checkAccess: async () => '',
    getFile: async k => store[k] || null,
    loadResources: async () => [{ id: 'u1', name: 'Agatti brochure', url: 'https://w/lead-docs/file/x' }],
    fetchPdf: async () => PDF,
    loadPackage: async id => (id === 'c:u2' ? { name: 'Agatti 3N', pdf_url: 'https://w/x', nights: 3 } : null),
    buildQuotePdf: async () => PDF,
    sendEmail: async m => { sent.push(m); return { ok: true }; },
    ...over,
  };
}
const base = { lead_id: 5, to: 'ravi@example.com', subject: 'Your Lakshadweep trip', message: 'Dear Ravi,\nAttached.' };

test('check: every attachment with its size, and why one cannot go', async () => {
  const items = [{ t: 'file', key: K('a') + '.pdf', name: 'ID proof' }, { t: 'file', key: K('c') + '.pdf', name: 'Gone' }, { t: 'res', id: 'u1' },
    { t: 'res', id: 'old' }, { t: 'pkg', id: 'c:u2' }, { t: 'quote', pkgId: 'c:u2', quote: { amount: 0 } }];
  const r = await leadEmailRun({}, 9, leadEmailParse({ ...base, items }), deps());
  assert.equal(r.status, 200);
  const it = r.body.items;
  assert.deepEqual(it.map(x => x.ok), [true, false, true, false, true, false]);
  assert.equal(it[0].name, 'ID-proof.pdf');
  assert.match(it[1].error, /deleted/);
  assert.match(it[3].error, /removed from the Package Catalogue/);
  assert.equal(it[4].name, 'Agatti-3N-Brochure.pdf');
  assert.match(it[5].error, /no amount/);
  assert.equal(r.body.total, PDF.length * 3);
  assert.ok(it.every(x => !('bytes' in x)));
});

test('send: from the CRM with every file attached; a missing one stops the send', async () => {
  const d = deps();
  const items = [{ t: 'file', key: K('a') + '.pdf', name: 'ID proof' }, { t: 'file', key: K('b') + '.png', name: 'Ticket' }, { t: 'quote', quote: { amount: 48000, islands: 'Agatti', ref: 'Q-7' } }];
  const r = await leadEmailRun({ client_name: 'Scallops' }, 9, leadEmailParse({ ...base, mode: 'send', cc: 'boss@example.com', items }), d);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.files, ['ID-proof.pdf', 'Ticket.png', 'Quotation-Q-7.pdf']);
  assert.equal(d.sent.length, 1);
  assert.deepEqual(d.sent[0].to, ['ravi@example.com']);
  assert.deepEqual(d.sent[0].cc, ['boss@example.com']);
  assert.equal(d.sent[0].attachments.length, 3);
  assert.equal(Buffer.from(d.sent[0].attachments[0].content, 'base64').toString(), '%PDF-1.4 hello');
  assert.match(d.sent[0].html, /Dear Ravi,<br>Attached\./);

  const d2 = deps();
  const r2 = await leadEmailRun({}, 9, leadEmailParse({ ...base, mode: 'send', items: [...items, { t: 'file', key: K('c') + '.pdf', name: 'Gone' }] }), d2);
  assert.equal(r2.status, 409);
  assert.match(r2.body.error, /"Gone" — This file was deleted/);
  assert.equal(d2.sent.length, 0);
});

test('limits: one file over 10 MB, all files over 25 MB, a wrong type', async () => {
  const big = new Uint8Array(LEAD_EMAIL_FILE_MAX + 1); big.set(PDF);
  const nine = new Uint8Array(9 * 1024 * 1024); nine.set(PDF);
  const store = { [K('d') + '.pdf']: { bytes: big }, [K('e') + '.pdf']: { bytes: nine }, [K('f') + '.pdf']: { bytes: enc('not a pdf') } };
  const d = deps({ getFile: async k => store[k] || null });
  const one = await leadEmailRun({}, 9, leadEmailParse({ ...base, items: [{ t: 'file', key: K('d') + '.pdf' }, { t: 'file', key: K('f') + '.pdf' }] }), d);
  assert.match(one.body.items[0].error, /Larger than 10 MB/);
  assert.match(one.body.items[1].error, /Only PDF, JPG, PNG and DOCX/);
  const three = Array(3).fill({ t: 'file', key: K('e') + '.pdf' });
  const r = await leadEmailRun({}, 9, leadEmailParse({ ...base, mode: 'send', items: three }), d);
  assert.equal(r.status, 413);
  assert.match(r.body.error, /27\.0 MB.*25 MB/);
  assert.equal(d.sent.length, 0);
});

test('a refused send says why; no access, no lead', async () => {
  const items = [{ t: 'file', key: K('a') + '.pdf' }];
  const r = await leadEmailRun({}, 9, leadEmailParse({ ...base, mode: 'send', items }), deps({ sendEmail: async () => ({ ok: false, error: 'Connect Resend first.' }) }));
  assert.equal(r.status, 502);
  assert.match(r.body.error, /Connect Resend first/);
  assert.equal((await leadEmailRun({}, 9, leadEmailParse({ ...base, lead_id: 6 }), deps())).status, 404);
  assert.equal((await leadEmailRun({}, 9, leadEmailParse(base), deps({ checkAccess: async () => 'Not your channel' }))).status, 403);
});

test('eml: an Outlook draft with the files attached', async () => {
  const items = [{ t: 'file', key: K('a') + '.pdf', name: 'ID proof' }, { t: 'file', key: K('b') + '.png', name: 'Ticket' }];
  const r = await leadEmailRun({}, 9, leadEmailParse({ ...base, subject: 'Trip ₹ quote', mode: 'eml', items }), deps());
  assert.equal(r.status, 200);
  assert.equal(r.filename, 'Trip-quote.eml');
  const eml = r.eml;
  assert.match(eml, /^X-Unsent: 1\r\n/);
  assert.match(eml, /\r\nTo: ravi@example\.com\r\n/);
  assert.match(eml, /\r\nSubject: =\?UTF-8\?B\?[A-Za-z0-9+/=]+\?=\r\n/);
  assert.match(eml, /Content-Type: application\/pdf; name="ID-proof\.pdf"/);
  assert.match(eml, /Content-Type: image\/png; name="Ticket\.png"/);
  assert.match(eml, /Content-Disposition: attachment; filename="ID-proof\.pdf"\r\n\r\nJVBERi0xLjQgaGVsbG8=/);
  assert.ok(!/\r\nFrom:/.test(eml));   // Outlook fills in the user's own mailbox
  assert.ok(eml.split('\r\n').every(line => line.length <= 998));
});

test('the quotation PDF can be built without a package (the real PDF builder)', async () => {
  const items = [{ t: 'quote', quote: { amount: 52000, islands: 'Agatti, Bangaram', nights: 4, adults: 2, ref: 'Q-12' } }];
  const real = deps({ buildQuotePdf: async (pkg, opts) => taBuildItineraryPdf(pkg, null, { agencyName: 'Scallops', ...opts }) });
  const r = await leadEmailRun({}, 9, leadEmailParse({ ...base, items }), real);
  assert.equal(r.body.items[0].ok, true, r.body.items[0].error);
  assert.equal(r.body.items[0].name, 'Quotation-Q-12.pdf');
  assert.ok(r.body.items[0].size > 1000);
});

test('the .eml body survives non-ASCII text', () => {
  const eml = leadEmailBuildEml({ to: ['a@b.co'], subject: 'Hi', text: 'Price ₹ 52,000', html: '<p>₹</p>', files: [] });
  const part = eml.split('Content-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n')[1].split('\r\n--')[0];
  assert.equal(Buffer.from(part.replace(/\r\n/g, ''), 'base64').toString(), 'Price ₹ 52,000');
});
