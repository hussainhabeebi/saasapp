// Guided WhatsApp shop (ecom-babyshop.js): the pure step logic.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BSHOP, babyShopTap, babyShopDecide, babyShopIsQuestion, babyShopParseName, babyShopParsePhone, babyShopParsePincode,
  babyShopParseAddress, babyShopSummaryText, babyShopConfirmedText, babyShopShippedText, babyShopStepPrompt, babyShopIsOpen,
  babyShopMaskPhone, babyShopIsCatalogAsk,
} from './ecom-babyshop.js';

const WA = '919800000001';
const cart = (over = {}) => ({ stage: 'name', order_ref: 'WA-1', lines: [{ title: 'Baby Lotion 200ml', quantity: 1, price: 425 }], total: 425, currency: 'INR', updated_at: new Date().toISOString(), ...over });

test('taps: button ids, titles with emoji and the same words typed', () => {
  assert.equal(babyShopTap('BSHOP_EXPLORE'), BSHOP.EXPLORE);
  assert.equal(babyShopTap('Explore Products 🛍️'), BSHOP.EXPLORE);
  assert.equal(babyShopTap('Talk to an Expert 😊'), BSHOP.EXPERT);
  assert.equal(babyShopTap('Confirm Order ✅'), BSHOP.CONFIRM);
  assert.equal(babyShopTap('Cancel & Reorder 🔄'), BSHOP.CANCEL);
  assert.equal(babyShopTap('use this number'), BSHOP.USE_NUMBER);
  assert.equal(babyShopTap('BSHOP_NOPE'), '');
  assert.equal(babyShopTap('my baby is 6 months'), '');
});

test('welcome on a greeting, catalogue on Explore or a browse ask, expert on its button', () => {
  assert.deepEqual(babyShopDecide({ text: 'Hi', ctx: {} }), { type: 'welcome' });
  assert.deepEqual(babyShopDecide({ text: 'hello 👋', ctx: { stage: 'done' } }), { type: 'welcome' });
  assert.deepEqual(babyShopDecide({ text: 'Explore Products 🛍️', ctx: {} }), { type: 'explore' });
  assert.deepEqual(babyShopDecide({ text: 'show me your products', ctx: {} }), { type: 'explore' });
  assert.deepEqual(babyShopDecide({ text: 'Talk to an Expert 😊', ctx: cart() }), { type: 'expert' });
  // Not the shop's: a plain question with no open order goes to the AI as before.
  assert.equal(babyShopDecide({ text: 'is your lotion safe for newborns?', ctx: {} }), null);
  assert.ok(!babyShopIsCatalogAsk('is this product safe?'));
});

test('details step by step: name → phone (or Use this number) → address (pincode picked up) → summary', () => {
  let ctx = cart();
  let a = babyShopDecide({ text: 'femina thomas', ctx, waPhone: WA });
  assert.deepEqual(a, { type: 'ask', step: 'phone', patch: { name: 'Femina Thomas', stage: 'phone' } });
  ctx = { ...ctx, ...a.patch };
  a = babyShopDecide({ text: 'Use this number', ctx, waPhone: WA });
  assert.equal(a.step, 'address'); assert.equal(a.patch.phone, WA);
  ctx = { ...ctx, ...a.patch };
  a = babyShopDecide({ text: 'Kizhakkethil House, Thazhava, Kollam 690523', ctx, waPhone: WA });
  assert.equal(a.step, 'confirm');
  assert.equal(a.patch.pincode, '690523');
  ctx = { ...ctx, ...a.patch };
  assert.equal(ctx.stage, 'confirm');
  // Without a pincode in the address, it is asked.
  a = babyShopDecide({ text: 'Thazhava, Kollam', ctx: { ...cart(), name: 'F', phone: WA, stage: 'address' } });
  assert.equal(a.step, 'pincode');
  a = babyShopDecide({ text: '690 523', ctx: { ...cart(), name: 'F', phone: WA, address: 'x', stage: 'pincode' } });
  assert.deepEqual(a, { type: 'ask', step: 'confirm', patch: { pincode: '690523', stage: 'confirm' } });
});

test('a question at any step goes to the AI (then the step is asked again); a wrong answer is re-asked', () => {
  for (const stage of ['name', 'phone', 'address', 'pincode', 'confirm', 'pay']) {
    const a = babyShopDecide({ text: 'Is this lotion safe for a 3 month old baby?', ctx: cart({ stage, name: 'F', phone: WA, address: 'x' }), waPhone: WA });
    assert.deepEqual(a, { type: 'ai' }, stage);
  }
  assert.deepEqual(babyShopDecide({ text: 'delivery charge?', ctx: cart() }), { type: 'ai' });
  assert.deepEqual(babyShopDecide({ text: '12345', ctx: cart({ stage: 'phone' }), waPhone: WA }), { type: 'ask', step: 'phone', retry: true, patch: {} });
  assert.deepEqual(babyShopDecide({ text: 'abc', ctx: cart({ stage: 'pincode' }) }), { type: 'ask', step: 'pincode', retry: true, patch: {} });
});

test('Order Summary: Confirm / Cancel & Reorder, change a detail; greeting mid-checkout resumes', () => {
  const ctx = cart({ stage: 'confirm', name: 'Femina Thomas', phone: WA, address: 'Thazhava', pincode: '690523' });
  assert.deepEqual(babyShopDecide({ text: 'Confirm Order ✅', ctx }), { type: 'confirm' });
  assert.deepEqual(babyShopDecide({ text: 'Cancel & Reorder 🔄', ctx }), { type: 'cancel' });
  assert.deepEqual(babyShopDecide({ text: 'change my address', ctx }), { type: 'ask', step: 'address', patch: { stage: 'address', address: '' } });
  assert.deepEqual(babyShopDecide({ text: 'hi', ctx }), { type: 'resume', greet: true });
  // A stale checkout (3+ days) no longer holds the customer.
  const old = { ...ctx, updated_at: new Date(Date.now() - 4 * 864e5).toISOString() };
  assert.ok(!babyShopIsOpen(old));
  assert.deepEqual(babyShopDecide({ text: 'hi', ctx: old }), { type: 'welcome' });
  assert.deepEqual(babyShopDecide({ text: 'Confirm Order ✅', ctx: old }), { type: 'expired' });
});

test('answer parsing', () => {
  assert.equal(babyShopParseName('My name is anu george'), 'Anu George');
  assert.equal(babyShopParseName('9876543210'), '');
  assert.equal(babyShopParsePhone('98765 43210'), '919876543210');
  assert.equal(babyShopParsePhone('+91 98765-43210'), '919876543210');
  assert.equal(babyShopParsePhone('09876543210'), '919876543210');
  assert.equal(babyShopParsePhone('12345'), '');
  assert.equal(babyShopParsePincode('PIN 690 523'), '690523');
  assert.equal(babyShopParseAddress('ok'), null);
  assert.ok(babyShopIsQuestion('do you have COD'));
  assert.ok(!babyShopIsQuestion('Femina Thomas'));
  assert.equal(babyShopMaskPhone(WA), '+91 ••••• •0001');
});

test('messages: summary, confirmed, shipped, and each step\'s prompt', () => {
  const ctx = cart({ stage: 'confirm', name: 'Femina Thomas', phone: WA, address: 'Thazhava', pincode: '690523' });
  const s = babyShopSummaryText(ctx);
  for (const part of ['*Order Summary*', 'Name : Femina Thomas', 'Phone no: +919800000001', 'Pincode: 690523', '1 X Baby Lotion 200ml', 'Total: ₹425.00']) assert.ok(s.includes(part), part);
  const conf = babyShopConfirmedText(ctx, { cod: true });
  assert.match(conf, /^Order Confirmed! ✅/);
  assert.match(conf, /1 × Baby Lotion 200ml/);
  assert.match(conf, /Cash on delivery/);
  const ship = babyShopShippedText({ tracking: 'AOC987654321IN', invoice: 'AOCINV25060321' });
  assert.match(ship, /on the way/); assert.match(ship, /Track ID: AOC987654321IN/); assert.match(ship, /Invoice No: AOCINV25060321/);
  assert.deepEqual(babyShopStepPrompt(ctx).buttons.map(b => b.value), [BSHOP.CONFIRM, BSHOP.CANCEL]);
  assert.deepEqual(babyShopStepPrompt({ stage: 'phone' }, { waPhone: WA }).buttons.map(b => b.value), [BSHOP.USE_NUMBER]);
  assert.deepEqual(babyShopStepPrompt({}, { brand: 'Little Steps' }).buttons.map(b => b.value), [BSHOP.EXPLORE, BSHOP.EXPERT]);
  assert.match(babyShopStepPrompt({}, { brand: 'Little Steps' }).text, /Welcome to \*Little Steps\*/);
  for (const b of [...babyShopStepPrompt(ctx).buttons, ...babyShopStepPrompt({}).buttons]) assert.ok([...b.title].length <= 20, b.title);
});
