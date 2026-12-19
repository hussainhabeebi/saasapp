// Guided WhatsApp shop end to end on an in-memory D1: cart → details → Order Summary → Confirm →
// pay (or COD) → Order Confirmed → Shipped, with the engine's turns (engineBabyShopTurn) in between.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { waShopProcessWebhook, waShopCheckoutGet, waShopGuidedShipped } from './wa-commerce.js';
import { engineBabyShopTurn, engineBabyShopResume } from './worker.js';

function d1(db){
  const prepare=(sql)=>{ let args=[]; const st={
    bind(...a){ args=a.map(v=>v===undefined?null:v); return st; },
    async run(){ const r=db.prepare(sql).run(...args); return {meta:{changes:Number(r.changes), last_row_id:Number(r.lastInsertRowid)}}; },
    async all(){ return {results:db.prepare(sql).all(...args)}; },
    async first(){ return db.prepare(sql).get(...args)||null; } }; return st; };
  return {prepare, async batch(stmts){ const out=[]; for(const s of stmts) out.push(await s.run()); return out; }};
}

const WA='919800000001';
const PRODUCTS=[{ Id: 11, name: 'Baby Lotion 200ml', sku: 'BL-1', price: 425, status: 'active', category: 'Skin care', image_url: 'https://img/l.jpg' }];

function harness(config={}){
  const sent=[], orders=[], patched=[];
  const c={ Id: 7, client_name: 'Little Steps', industry: 'ecommerce', wa_phone_id: 'PH', wa_token: 'tok',
    wa_shop_config: JSON.stringify({ catalog_id: '555', carts: true, guided_checkout: true, linked_at: '2026-12-01', ...config }) };
  const env={ DB: d1(new DatabaseSync(':memory:')) };
  const deps={
    json: (d, s) => ({ d, s }), reportOpsError: async (e, what, err) => { throw err; },
    getClientById: async () => c, resolveMetaCredentials: () => ({ wa_token: 'tok', wa_phone_id: 'PH', waba_id: 'W' }),
    ecomResolveTable: async (env, cid, kind) => kind, ecomListClientRows: async () => PRODUCTS, ecomListActiveProducts: async () => PRODUCTS,
    ensureEcomOrderFields: async () => {},
    ncFetch: async (env, path, opts = {}) => {
      if (opts.method === 'POST') { const row={ Id: 90+orders.length, ...opts.body }; orders.push(row); return { ok: true, json: async () => row }; }
      if (opts.method === 'PATCH') { patched.push(opts.body); Object.assign(orders.find(o=>o.Id===opts.body.Id)||{}, opts.body); return { ok: true, json: async () => ({}) }; }
      const ref=decodeURIComponent(path).match(/order_id,eq,([^)]+)/)?.[1];
      return { ok: true, json: async () => ({ list: orders.filter(o=>!ref||o.order_id===ref) }) };
    },
  };
  globalThis.fetch=async (url, opts) => { sent.push({ url: String(url), body: opts?.body ? JSON.parse(opts.body) : null }); return { ok: true, status: 200, json: async () => ({ messages: [{ id: 'wamid.out' }] }), text: async () => '' }; };
  const wa=()=>sent.filter(s=>/\/PH\/messages$/.test(s.url)).map(s=>s.body);
  return { c, env, deps, sent, orders, patched, wa };
}
const cartHook=(id='wamid.1')=>({ entry: [{ changes: [{ field: 'messages', value: {
  metadata: { phone_number_id: 'PH' }, contacts: [{ wa_id: WA, profile: { name: 'Femina' } }],
  messages: [{ id, from: WA, type: 'order', order: { catalog_id: '555', product_items: [{ product_retailer_id: 'lv_11', quantity: 1, item_price: 425, currency: 'INR' }] } }],
} }] }] });
const msgText=m=>m.type==='text'?m.text.body:m.interactive?.body?.text||'';

// One customer message through the engine's guided-shop turn (what handleEngineWebhook does).
async function say(h, text){
  const state={ phone: WA, convId: 42, stage: 'new', lead: { Phone: WA }, history: [] };
  const out=await engineBabyShopTurn(h.env, h.c, 7, state, text, { deps: h.deps });
  if(out?.turn){ await out.turn.deliver?.(); await out.after?.(1); }
  return out;
}

test('cart → details step by step → Order Summary → Confirm (cash on delivery) → Order Confirmed', async () => {
  const h=harness();
  await waShopProcessWebhook(h.env, h.deps, h.c, cartHook());
  assert.equal(h.orders.length, 1);
  assert.equal(h.orders[0].status, 'pending');
  let msgs=h.wa();
  assert.match(msgText(msgs[0]), /Before confirming your order, please share the following details/);
  assert.match(msgText(msgs[1]), /full name/);
  assert.equal((await waShopCheckoutGet(h.env, 7, WA)).stage, 'name');

  await say(h, 'Femina Thomas');
  let last=h.wa().at(-1);
  assert.equal(last.interactive.type, 'button');
  assert.match(last.interactive.body.text, /contact number/);
  assert.equal(last.interactive.action.buttons[0].reply.id, 'BSHOP_USE_NUMBER');

  await say(h, 'Use this number');
  await say(h, 'Kizhakkethil House, Thazhava, Kollam 690523');
  last=h.wa().at(-1);
  assert.match(last.interactive.body.text, /\*Order Summary\*/);
  assert.match(last.interactive.body.text, /Name : Femina Thomas/);
  assert.match(last.interactive.body.text, /Pincode: 690523/);
  assert.deepEqual(last.interactive.action.buttons.map(b=>b.reply.id), ['BSHOP_CONFIRM', 'BSHOP_CANCEL']);

  await say(h, 'Confirm Order ✅');
  const order=h.orders[0];
  assert.equal(order.status, 'processing');
  assert.equal(order.customer_name, 'Femina Thomas');
  assert.match(order.delivery_address, /690523/);
  assert.equal((await waShopCheckoutGet(h.env, 7, WA)).stage, 'done');
});

test('a question mid-checkout is left to the AI (with a note), and the step is kept', async () => {
  const h=harness();
  await waShopProcessWebhook(h.env, h.deps, h.c, cartHook());
  await say(h, 'Femina Thomas');
  const before=h.wa().length;
  const out=await say(h, 'Is the lotion safe for a 2 month old?');
  assert.equal(out.ai, true);
  assert.match(out.note, /waiting for their contact number/);
  assert.equal(h.wa().length, before);
  assert.equal((await waShopCheckoutGet(h.env, 7, WA)).stage, 'phone');
  // After the AI's answer goes out: "Now, back to your order 👇" + the same step, with its button.
  const routing={ reply: 'Yes — it is gentle enough from birth.', route: 'ecom_faq' };
  await engineBabyShopResume(h.env, h.c, 7, 42, WA, { babyShopCtx: out.ctx, inboxId: '' }, routing);
  const resume=h.sent.filter(s=>/graph\.facebook\.com\/v24\.0\/PH\/messages$/.test(s.url)).at(-1).body;
  assert.match(resume.interactive.body.text, /^Now, back to your order 👇\n\n📞 Your \*contact number\*/);
  assert.equal(resume.interactive.action.buttons[0].reply.id, 'BSHOP_USE_NUMBER');
  assert.match(routing.reply, /gentle enough from birth\.\n\nNow, back to your order/);
  assert.deepEqual(routing.quickReplies.map(q=>q.value), ['BSHOP_USE_NUMBER']);
});

test('WhatsApp Pay: Confirm sends Review and pay; the payment webhook sends Order Confirmed; Shipped sends tracking', async () => {
  const h=harness({ payment_mode: 'whatsapp_pay', payment_config: 'ls-rzp', pay_within_mins: 1800 });
  await waShopProcessWebhook(h.env, h.deps, h.c, cartHook());
  for(const t of ['Femina Thomas', '9876543210', 'Thazhava, Kollam', '690523', 'Confirm Order ✅']) await say(h, t);
  const pay=h.wa().at(-1);
  assert.equal(pay.interactive.type, 'order_details');
  assert.match(pay.interactive.body.text, /within 1800 mins/);
  assert.ok(pay.interactive.action.parameters.order.expiration.timestamp);
  assert.equal((await waShopCheckoutGet(h.env, 7, WA)).stage, 'pay');
  assert.equal(h.orders[0].customer_phone, WA);
  assert.match(h.orders[0].delivery_address, /Thazhava, Kollam — PIN 690523 — Contact: \+919876543210/);

  const ref=h.orders[0].order_id;
  await waShopProcessWebhook(h.env, h.deps, h.c, { entry: [{ changes: [{ field: 'messages', value: { metadata: { phone_number_id: 'PH' },
    statuses: [{ id: 'st1', recipient_id: WA, type: 'payment', status: 'captured', payment: { reference_id: ref, amount: { value: 42500, offset: 100 }, transaction: { id: 'pay_9', type: 'upi', status: 'success' } } }] } }] }] });
  assert.match(msgText(h.wa().at(-1)), /^Order Confirmed! ✅/);
  assert.equal(h.orders[0].status, 'processing');

  const r=await waShopGuidedShipped(h.env, h.deps, h.c, { ...h.orders[0], status: 'shipped', tracking_number: 'AOC987654321IN', invoice_no: 'AOCINV1' });
  assert.equal(r.ok, true);
  const ship=h.wa().at(-1);
  assert.equal(ship.to, WA);
  assert.match(ship.text.body, /on the way/);
  assert.match(ship.text.body, /AOC987654321IN/);
});

test('Cancel & Reorder cancels the order and sends the catalogue again; Hi welcomes with the two buttons', async () => {
  const h=harness();
  await waShopProcessWebhook(h.env, h.deps, h.c, cartHook());
  for(const t of ['Femina Thomas', 'Use this number', 'Thazhava, Kollam 690523', 'Cancel & Reorder 🔄']) await say(h, t);
  assert.equal(h.orders[0].status, 'cancelled');
  const cat=h.wa().at(-1);
  assert.equal(cat.interactive.type, 'catalog_message');
  assert.match(cat.interactive.body.text, /cancelled/);

  const h2=harness({ welcome_image: 'https://img/logo.jpg' });
  await say(h2, 'Hi');
  const w=h2.wa().at(-1);
  assert.equal(w.interactive.header.image.link, 'https://img/logo.jpg');
  assert.match(w.interactive.body.text, /Welcome to \*Little Steps\*/);
  assert.deepEqual(w.interactive.action.buttons.map(b=>b.reply.id), ['BSHOP_EXPLORE', 'BSHOP_EXPERT']);
  await say(h2, 'Explore Products 🛍️');
  assert.equal(h2.wa().at(-1).interactive.type, 'catalog_message');
});

test('switched off: nothing changes (plain cart reply, no engine turn)', async () => {
  const h=harness({ guided_checkout: false });
  await waShopProcessWebhook(h.env, h.deps, h.c, cartHook());
  assert.match(msgText(h.wa()[0]), /Cash on delivery/);
  assert.equal(await say(h, 'Hi'), null);
});
