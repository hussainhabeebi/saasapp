// 4L style (four-l.js): Baby Care + bot answers product questions only, team handles the rest.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fourLDecide, fourLIsProductQuery, fourLIsStyle, ecomStyleIsBabyCare, fourLHandoffText, fourLExtraKeywords, FOUR_L_DEFAULT_HANDOFF } from './four-l.js';
import { ecomIsBabyCare } from './worker.js';

const c4l = { bot_config: JSON.stringify({ ecom_communication_style: 'four_l' }) };

test('4L is a style of its own and runs everything Baby Care runs', () => {
  assert.equal(fourLIsStyle(c4l), true);
  assert.equal(fourLIsStyle({ bot_config: JSON.stringify({ ecom_communication_style: 'baby_care' }) }), false);
  assert.equal(ecomStyleIsBabyCare('four_l'), true);
  assert.equal(ecomStyleIsBabyCare('baby_care'), true);
  assert.equal(ecomStyleIsBabyCare('fashion'), false);
  assert.equal(ecomIsBabyCare(c4l), true);
});

test('size, colour, price, stock, fabric and photo questions are product questions', () => {
  for (const q of ['What sizes do you have?', 'Is this available in red colour?', 'price?', 'Do you have XL?',
    'Is it cotton?', 'send photos', 'any new arrivals', 'size 38 undo', 'kalar ethra und', 'വില എത്ര'])
    assert.equal(fourLIsProductQuery(q), true, q);
});

test('a product named in the message counts, other questions do not', () => {
  const products = [{ name: 'Princess Frill Set', sku: 'BABY-PINK-01', category: 'Baby Sets' }];
  assert.equal(fourLIsProductQuery('princess frill set', { products }), true);
  assert.equal(fourLIsProductQuery('Where is your shop located?', { products }), false);
  assert.equal(fourLIsProductQuery('I want a refund for the red dress', { products }), false);
});

test('decide: greeting and product questions → bot, anything else → team', () => {
  assert.equal(fourLDecide({ text: 'Hi', isNewLead: true }), 'bot');
  assert.equal(fourLDecide({ text: 'What sizes are available?' }), 'bot');
  assert.equal(fourLDecide({ text: 'Where is my order?' }), 'handoff');
  assert.equal(fourLDecide({ text: 'What time do you close today?' }), 'handoff');
  assert.equal(fourLDecide({ text: 'BABY_TIER_PREMIUM' }), 'bot');
  // In a shopping step, typed answers (name, address) belong to the flow.
  assert.equal(fourLDecide({ text: 'Rahul, MG Road Kochi', stage: 'order_collect_address' }), 'bot');
});

test('while with the team: product questions in between are still answered, the rest stays silent', () => {
  const lead = { Handover: 'Yes', Stage: 'human_handover' };
  assert.equal(fourLDecide({ text: 'Do you have this in blue colour?', lead, stage: 'human_handover' }), 'bot');
  assert.equal(fourLDecide({ text: 'any update on my complaint?', lead, stage: 'human_handover' }), 'queue');
  assert.equal(fourLDecide({ text: 'hi', lead, stage: 'human_handover' }), 'queue');
  assert.equal(fourLDecide({ text: 'ok thanks', lead, stage: 'human_handover' }), 'queue');
});

test('acknowledgements never trigger a team handoff', () => {
  assert.equal(fourLDecide({ text: 'ok', stage: 'enquiry' }), 'queue');
});

test('handoff note: custom text, welcome line for a new customer', () => {
  assert.equal(fourLHandoffText(c4l), FOUR_L_DEFAULT_HANDOFF);
  const custom = { bot_config: { ecom_communication_style: 'four_l', four_l_handoff_text: 'Our team will reply soon.' } };
  assert.equal(fourLHandoffText(custom), 'Our team will reply soon.');
  assert.match(fourLHandoffText(custom, { isNewLead: true, name: 'Anu K', business: '4L Fashion' }), /^Hi Anu 🌸 Welcome to \*4L Fashion\* 💖/);
});

test('extra keywords from settings count as product questions', () => {
  const c = { bot_config: { four_l_product_keywords: 'anarkali, co-ord' } };
  const extraKeywords = fourLExtraKeywords(c);
  assert.deepEqual(extraKeywords, ['anarkali', 'co-ord']);
  assert.equal(fourLDecide({ text: 'anarkali undo?', extraKeywords }), 'bot');
});

test('a cut-off or partly typed product name still counts as a product question', async () => {
  const { fourLMentionsCatalogue } = await import('./four-l.js');
  const products = [{ name: 'Royal Ivory Embroidered Sharara Suit Set', sku: 'RIS-01', category: 'Salwar Suits' }];
  assert.equal(fourLMentionsCatalogue('Royal Ivory Embroidered Sharara Suit Se', { products }), true);
  assert.equal(fourLMentionsCatalogue('royal ivory sharara', { products }), true);
  assert.equal(fourLMentionsCatalogue('is the shop open on friday', { products }), false);
  assert.equal(fourLDecide({ text: 'Royal Ivory Embroidered Sharara Suit Se', products }), 'bot');
  assert.equal(fourLDecide({ text: 'CHAT_ORDER_START' }), 'bot');
});

test('product card and checkout text carry the checkout link', async () => {
  const { fourLProductCard, fourLCheckoutText } = await import('./four-l.js');
  assert.match(fourLProductCard('*Suit*\nQAR 190', 'https://4l.example/p/1'), /Check out here:\nhttps:\/\/4l\.example\/p\/1$/);
  assert.equal(fourLProductCard('*Suit*', ''), '*Suit*');
  assert.match(fourLCheckoutText({ name: 'Suit' }, 'https://x.y/z'), /\*Suit\*[\s\S]*https:\/\/x\.y\/z/);
});

test('4L card: no baby emoji, one checkout link; photos in order', async () => {
  const { fourLCardText, fourLProductImages, fourLPhotoCaption } = await import('./four-l.js');
  const p = { name: 'Embroidered Straight-Cut Suit Set', description: 'Elegant suit.', price: 150, currency: 'QAR', size: 'M, L', color: 'Ivory white',
    product_link: 'https://4lfashion.com.qa/products/1', image_url: '//cdn.x/a.webp', image_url_2: 'https://cdn.x/b.jpg', image_url_3: 'https://cdn.x/b.jpg' };
  const card = fourLCardText(p, 'https://4lfashion.com.qa/products/1');
  assert.doesNotMatch(card, /🍼/);
  assert.equal(card.match(/https:\/\/4lfashion/g).length, 1);
  assert.match(card, /QAR 150/);
  assert.deepEqual(fourLProductImages(p), ['https://cdn.x/a.webp', 'https://cdn.x/b.jpg']);
  assert.equal(fourLPhotoCaption(p), '🌸 *Embroidered Straight-Cut Suit Set*\n💖 QAR 150');
});

test('4L finds same-name variants and dedupes menu rows', async () => {
  const { fourLFindProducts, fourLDedupeItems } = await import('./four-l.js');
  const products = [{ name: 'Elegant Embroidered Straight-Cut Suit Set', sku: 'A', color: 'Ivory' }, { name: 'Elegant Embroidered Straight-Cut Suit Set', sku: 'B', color: 'Aqua Green' }, { name: 'Embroidered Straight-Cut Suit Set', sku: 'C' }];
  assert.deepEqual(fourLFindProducts('Elegant Embroidered Straight-Cut Suit Set', products).map(p => p.sku), ['A', 'B']);
  assert.deepEqual(fourLFindProducts('Embroidered Straight-Cut Suit Set', products).map(p => p.sku), ['C']);
  assert.deepEqual(fourLDedupeItems([{ title: 'Kurta & sets' }, { title: 'Kurta & Sets' }, { title: 'Kurta and sets' }, { title: 'Salwar suits' }]).map(i => i.title), ['Kurta & sets', 'Salwar suits']);
});

test('variant choice shows name and colour only, never the size list', async () => {
  const { fourLVariantTitle } = await import('./four-l.js');
  const p = { name: 'Floral Embroidery Kurti', color: 'Deep Teal Green', size: '3XL, 4XL, 5XL, L, M, XL, XXL', variant: 'Deep Teal Green / 3XL, Deep Teal Green / 4XL' };
  assert.equal(fourLVariantTitle(p), 'Floral Embroidery Kurti – Deep Teal Green');
  assert.equal(fourLVariantTitle({ name: 'Floral Embroidery Kurti', variant: 'Blue / 3XL, Blue / 4XL' }), 'Floral Embroidery Kurti – Blue');
  assert.equal(fourLVariantTitle({ name: 'Plain Kurti' }), 'Plain Kurti');
});

test('AI catalogue context puts the asked-for product first, even deep in a big catalogue', async () => {
  const { ecomRankProductsForQuery } = await import('./worker.js');
  const products = Array.from({ length: 150 }, (_, i) => ({ name: `Plain Suit ${i}`, category: 'Salwar suits' }));
  products.push({ name: 'Floral Embroidery Kurti', color: 'Blue', category: 'Kurtis' });
  const top = ecomRankProductsForQuery(products, 'Floral Embroidery').slice(0, 30);
  assert.equal(top[0].name, 'Floral Embroidery Kurti');
  assert.equal(ecomRankProductsForQuery(products, '')[0].name, 'Plain Suit 0');
});

test('photos follow an AI answer that names products', async () => {
  const { fourLProductsNamedIn } = await import('./four-l.js');
  const products = [{ name: 'Navy Blue Floral Embroidered Kurta Set' }, { name: 'Olive Green Rose Embroidered Kurta Set' }, { name: 'Kurta Set' }, { name: 'Plain Suit' }];
  const reply = 'These are in stock:\n• Navy Blue Floral Embroidered Kurta Set, QAR 135\n• Olive Green Rose Embroidered Kurta Set, QAR 180';
  assert.deepEqual(fourLProductsNamedIn(reply, products).map(p => p.name), ['Navy Blue Floral Embroidered Kurta Set', 'Olive Green Rose Embroidered Kurta Set']);
});

test('image proxy fallback converts to JPEG', async () => {
  const { fourLImageProxyUrl } = await import('./worker.js');
  assert.equal(fourLImageProxyUrl('https://4lfashion.com.qa/a b.webp'), 'https://wsrv.nl/?url=https%3A%2F%2F4lfashion.com.qa%2Fa%20b.webp&output=jpg&q=85&w=1600&we');
});

test('WebP photos are converted to JPEG before going to WhatsApp', async () => {
  const { waPhotoNeedsConversion, waFetchPhoto, fourLImageProxyUrl } = await import('./worker.js');
  assert.equal(waPhotoNeedsConversion('image/webp', 'https://x/a.webp'), true);
  assert.equal(waPhotoNeedsConversion('image/avif', 'https://x/a'), true);
  assert.equal(waPhotoNeedsConversion('image/jpeg', 'https://x/a.webp'), false);
  assert.equal(waPhotoNeedsConversion('application/octet-stream', 'https://x/a.jpg'), false);
  const realFetch = globalThis.fetch;
  const asked = [];
  globalThis.fetch = async (url) => {
    asked.push(String(url));
    const isProxy = String(url).startsWith('https://wsrv.nl/');
    return new Response(new Blob([new Uint8Array(10)]), { status: 200, headers: { 'content-type': isProxy ? 'image/jpeg' : 'image/webp' } });
  };
  try {
    const photo = await waFetchPhoto('https://4lfashion.com.qa/uploads/kurti.webp');
    assert.equal(photo.error, undefined);
    assert.equal(photo.type, 'image/jpeg');
    assert.equal(photo.name, 'photo.jpg');
    assert.equal(photo.converted, true);
    assert.deepEqual(asked, ['https://4lfashion.com.qa/uploads/kurti.webp', fourLImageProxyUrl('https://4lfashion.com.qa/uploads/kurti.webp')]);
  } finally { globalThis.fetch = realFetch; }
});

// ── 4L Fashion, Nov 2026: sizes shown as available that weren't ──────────────────────────────
test('asked sizes are read from the message in every common spelling', async () => {
  const { fourLAskedSizes } = await import('./four-l.js');
  const cases = {
    '3XL available?': ['3xl'], 'Do you have this in 3xl': ['3xl'], 'xxl': ['2xl'], 'XXXL undo': ['3xl'],
    'size 40': ['40'], '38 size available': ['38'], 'is size 3 available': ['3'], 'S size': ['s'],
    'do you have it in medium': ['m'], 'kurti in XL and 2XL': ['xl', '2xl'], '2-3 yrs undo': ['2-3y'], 'free size?': ['free'],
  };
  for (const [q, want] of Object.entries(cases)) assert.deepEqual(fourLAskedSizes(q), want, q);
  for (const q of ['I m looking for kurti', 'Hi', 'send photos', 'price?', 'show me dresses', 'large collection', 'BABY_VIEW_CATALOG', 'CHAT_ORDER_START'])
    assert.deepEqual(fourLAskedSizes(q), [], q);
});

test('a Kurti stocked only in XL is NOT available in 3XL', async () => {
  const { fourLSizeCheck, fourLSizeReply } = await import('./four-l.js');
  const kurti = { name: 'Floral Kurti', size: 'XL', stock: 4 };
  const chk = fourLSizeCheck(kurti, ['3xl']);
  assert.deepEqual(chk.missing, ['3xl']);
  assert.deepEqual(chk.available, []);
  const reply = fourLSizeReply(kurti, ['3xl']);
  assert.match(reply, /not available in \*3XL\*/);
  assert.match(reply, /Sizes available:\* XL/);
  assert.doesNotMatch(reply, /^Yes/);
  assert.match(fourLSizeReply(kurti, ['xl']), /^Yes 💖 \*Floral Kurti\* is available in \*XL\*/);
});

test('only sizes actually added count — "3, 4, 5, XL" has no 6 and no 3XL', async () => {
  const { fourLProductSizes, fourLSizeCheck } = await import('./four-l.js');
  const p = { name: 'Girls Frock', size: '3, 4, 5, XL' };
  assert.deepEqual(fourLProductSizes(p).map(s => s.key), ['3', '4', '5', 'xl']);
  assert.deepEqual(fourLSizeCheck(p, ['4']).missing, []);
  assert.deepEqual(fourLSizeCheck(p, ['6']).missing, ['6']);
  assert.deepEqual(fourLSizeCheck(p, ['3xl']).missing, ['3xl']);
  // "XXL" on the product and "2XL" from the customer are the same size.
  assert.deepEqual(fourLSizeCheck({ size: 'M / L / XXL' }, ['2xl']).missing, []);
});

test('out of stock → no size is available; no size list → nothing is confirmed', async () => {
  const { fourLSizeCheck, fourLSizeReply } = await import('./four-l.js');
  const sold = { name: 'Silk Saree', size: 'Free Size', stock: 0 };
  assert.equal(fourLSizeCheck(sold, ['free']).outOfStock, true);
  assert.match(fourLSizeReply(sold, ['free']), /out of stock/);
  const noSizes = fourLSizeCheck({ name: 'Plain Top', stock: 3 }, ['xl']);
  assert.equal(noSizes.known, false);
  assert.deepEqual(noSizes.available, []);
});

test('of several products, only those with the asked size are offered', async () => {
  const { fourLProductsWithSizes, fourLStripSizes } = await import('./four-l.js');
  const list = [{ name: 'A Kurti', size: 'XL' }, { name: 'B Kurti', size: 'L, XL, XXXL' }, { name: 'C Kurti', size: '3XL', stock: 0 }, { name: 'D Kurti' }];
  assert.deepEqual(fourLProductsWithSizes(list, ['3xl']).map(p => p.name), ['B Kurti']);
  assert.equal(fourLStripSizes('Do you have kurti in 3XL?'), 'kurti');
  assert.equal(fourLStripSizes('3XL available?'), '');
});

test('in-chat order only offers the sizes the product has', async () => {
  const { ecomChatOrderSeed, ecomChatOrderSystemPrompt } = await import('./worker.js');
  const seed = ecomChatOrderSeed({ name: 'Floral Kurti', size: 'XL', price: 120, currency: 'QAR' });
  assert.equal(seed.sizes, 'XL');
  assert.match(ecomChatOrderSystemPrompt({}, seed, 'en'), /Sizes available: XL — ONLY these sizes can be ordered/);
  assert.equal(ecomChatOrderSeed({ name: 'Plain' }).sizes, undefined);
});

test('size turn: straight answer + related products only, no photos unless asked', async () => {
  const { engineFourLSizeTurn } = await import('./worker.js');
  const { fourLAskedSizes } = await import('./four-l.js');
  const realFetch = globalThis.fetch;
  let photos = 0;
  globalThis.fetch = async (url, opt) => {
    if (opt?.body instanceof FormData && opt.body.has('attachments[]')) photos++;
    return new Response(JSON.stringify({ id: 1 }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    const c = { client_name: '4L', chatwoot_base: 'https://cw.test', chatwoot_account_id: '1', chatwoot_token: 't', bot_config: JSON.stringify({ ecom_communication_style: 'four_l' }) };
    const env = { DB: { prepare: () => ({ bind: () => ({ all: async () => ({ results: [] }), first: async () => null, run: async () => ({}) }) }) } };
    const products = [{ name: 'Floral Kurti', sku: 'FK1', size: 'XL', stock: 3, category: 'Kurtis' },
      { name: 'Rose Kurti', sku: 'RK1', size: 'L, XL, 3XL', stock: 2, category: 'Kurtis' },
      { name: 'Silk Saree', sku: 'SS1', size: 'Free Size', category: 'Sarees' }];
    const run = async (text, lead = {}, matchedCategory = '') => {
      const routing = {};
      const r = await engineFourLSizeTurn(env, c, 1, 10, '+97455', 'en', routing, { lead }, text, fourLAskedSizes(text), products, { matchedCategory });
      return { text: r?.text || '', buttons: (routing.quickReplies || []).map(b => b.value) };
    };
    const a = await run('3XL available?', { 'Last Product Sku': 'FK1' });
    assert.match(a.text, /Floral Kurti\* is not available in \*3XL\*/);
    assert.deepEqual(a.buttons, ['RK1']); // the related Kurti that has 3XL — not the category menu
    const b = await run('XL undo?', { 'Last Product Sku': 'FK1' });
    assert.match(b.text, /^Yes 💖/);
    const k = await run('do you have kurti in 3xl', {}, 'Kurtis');
    assert.deepEqual(k.buttons, ['RK1']);
    assert.equal(photos, 0);
  } finally { globalThis.fetch = realFetch; }
});
