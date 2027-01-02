import test from 'node:test';
import assert from 'node:assert/strict';
import {kbLinksMissing, kbWithLinks} from './worker.js';

test('links the AI summary dropped are put back at the top', ()=>{
  const input='## ORDER LINK\nShare https://shop.example.com/store. when they want to buy.\nMore at https://example.com/faq';
  assert.deepEqual(kbLinksMissing(input, 'Store: https://shop.example.com/store'), ['https://example.com/faq']);
  const out=kbWithLinks(input, '## ABOUT\nWe sell tees.');
  assert.match(out, /^## LINKS\n- https:\/\/shop\.example\.com\/store\n- https:\/\/example\.com\/faq\n\n## ABOUT/);
  assert.equal(kbWithLinks(input, 'https://shop.example.com/store https://example.com/faq'), 'https://shop.example.com/store https://example.com/faq');
});
