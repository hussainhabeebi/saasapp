// Scallops Package Catalogue: uploaded PDFs are stored under scdocs/<client>/<32 hex>.pdf and served by
// GET /lead-docs/file/<key>; sending one reads it back from storage by its link.
import test from 'node:test';
import assert from 'node:assert/strict';
import { scDocKeyValid, scDocKeyFromUrl, scCataloguePackages } from './worker.js';

const KEY = 'scdocs/9/' + 'ab'.repeat(16) + '.pdf';

test('only well-formed catalogue keys are served', () => {
  assert.equal(scDocKeyValid(KEY), true);
  for (const bad of ['scdocs/9/abc.pdf', 'scdocs/x/' + 'a'.repeat(32) + '.pdf', '../' + KEY, KEY + '.exe', 'bcmedia/9/' + 'a'.repeat(32) + '.pdf', ''])
    assert.equal(scDocKeyValid(bad), false, bad);
});

test('the key is read back from a catalogue link — other links are not ours', () => {
  assert.equal(scDocKeyFromUrl('https://api.example.workers.dev/lead-docs/file/' + KEY), KEY);
  assert.equal(scDocKeyFromUrl('https://api.example.workers.dev/lead-docs/file/' + KEY + '?v=2'), KEY);
  assert.equal(scDocKeyFromUrl('https://drive.google.com/file/d/abc/view'), '');
  assert.equal(scDocKeyFromUrl('https://evil.example/lead-docs/file/scdocs/9/short.pdf'), '');
});

test('package PDFs in the catalogue become packages (id c:<doc id>) with their price and PDF', () => {
  const c = { scallops_config: JSON.stringify({ resources: [
    { id: 'u1', kind: 'package', name: 'Agatti Water Sports', url: 'https://w.example/lead-docs/file/' + KEY, price: 18500, nights: 3, dest: 'Agatti Island' },
    { id: 'u2', kind: 'brochure', name: 'Company brochure', url: 'https://w.example/b.pdf' },
    { id: 'u3', kind: 'package', name: 'No link' }] }) };
  assert.deepEqual(scCataloguePackages(c), [{ id: 'c:u1', name: 'Agatti Water Sports', destination: 'Agatti Island', nights: 3, price: 18500, currency: 'INR',
    child_price: 0, brochure: true, pdf_url: 'https://w.example/lead-docs/file/' + KEY, cat: true }]);
  assert.deepEqual(scCataloguePackages({ scallops_config: 'not json' }), []);
});
