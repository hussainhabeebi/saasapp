// Lead Routing → 🤝 Hand ready buyers to their assigned person.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bhSettings, bhBuyingWords, bhBuyingIntent, bhDetailsShared, bhPickPerson, bhHandoffMessage, bhShouldHandOff, bhWaLink } from './buyer-handoff.js';
import { engineBuyerHandoffTurn, engineManualTakeoverActive } from './worker.js';

const routing = o => ({ lead_routing: JSON.stringify(o) });

test('off unless switched on, and never for travel agencies', () => {
  assert.equal(bhSettings({}).on, false);
  assert.equal(bhSettings(routing({ buyerHandoff: { enabled: 'yes' } })).on, false);
  assert.equal(bhSettings({ ...routing({ buyerHandoff: { enabled: true } }), industry: 'ecommerce' }).on, true);
  assert.equal(bhSettings({ ...routing({ buyerHandoff: { enabled: true } }), industry: 'travel' }).on, false);
  assert.equal(bhSettings(routing({ buyerHandoff: { enabled: true } }), { travel: true }).on, false);
  assert.equal(bhSettings(routing({ buyerHandoff: { enabled: true, message: ' Hi {name} ' } })).message, 'Hi {name}');
  assert.equal(bhSettings({ lead_routing: 'not json' }).on, false);
});

test('buying words, in English and Manglish', () => {
  for (const t of ["I'll take it", 'ok I want to buy', 'how do I pay?', 'send the payment link', 'place my order', 'order this pls', 'book it', 'ithu venam', 'edukkam', 'ready to order'])
    assert.equal(bhBuyingWords(t), true, t);
  for (const t of ['price?', 'do you have red', 'not now, maybe later', "don't want to buy", 'hi', 'is it cotton', ''])
    assert.equal(bhBuyingWords(t), false, t);
});

test('buying intent: words, the BOOKING intent, or a high win chance', () => {
  assert.equal(bhBuyingIntent({ intent: 'BOOKING' }, 'ok'), true);
  assert.equal(bhBuyingIntent({ intent: 'QUESTION', aiWinProbability: 85 }, 'is size 6 there'), true);
  assert.equal(bhBuyingIntent({ intent: 'QUESTION', aiWinProbability: 60 }, 'is size 6 there'), false);
  assert.equal(bhBuyingIntent({ intent: 'DELAY', aiWinProbability: 95 }, 'later'), false);
  assert.equal(bhBuyingIntent(null, "I'll take it"), true);
});

test('details shared: a price or a real description from the business', () => {
  assert.equal(bhDetailsShared([{ role: 'assistant', content: 'The baby set is ₹899 with free delivery.' }]), true);
  assert.equal(bhDetailsShared([{ role: 'assistant', content: 'It costs 1,200 AED' }]), true);
  assert.equal(bhDetailsShared([{ role: 'assistant', content: 'Rs 450 only' }]), true);
  assert.equal(bhDetailsShared([{ role: 'assistant', content: 'x '.repeat(80) }]), true);
  assert.equal(bhDetailsShared([{ role: 'assistant', content: 'Hi! How can I help?' }]), false);
  assert.equal(bhDetailsShared([{ role: 'user', content: 'Is it ₹899?' }]), false);
  assert.equal(bhDetailsShared([]), false);
});

test('who gets the customer: owner, then catch-all, then account owner — with a number', () => {
  const base = { members: ['asha@x.com', 'ravi@x.com'], accountOwner: 'boss@x.com', numbers: { 'asha@x.com': '+91 98470 11111', 'boss@x.com': '919800000000' } };
  assert.deepEqual(bhPickPerson({ ...base, owner: 'Asha@x.com' }), { email: 'asha@x.com', phone: '919847011111', why: 'owner' });
  assert.deepEqual(bhPickPerson({ ...base, owner: 'ravi@x.com', catchall: 'asha@x.com' }), { email: 'asha@x.com', phone: '919847011111', why: 'catchall' });
  assert.deepEqual(bhPickPerson({ ...base, owner: 'left@x.com' }), { email: 'boss@x.com', phone: '919800000000', why: 'account_owner' });
  assert.equal(bhPickPerson({ members: ['ravi@x.com'], owner: 'ravi@x.com', numbers: {} }), null);
});

test('the message and button', () => {
  const m = bhHandoffMessage({ staffName: 'Asha Menon', staffPhone: '919847011111', customerName: 'Rahul K', business: 'Couplo', product: 'Premium baby set' });
  assert.match(m.text, /Great choice Rahul!.*\*Asha Menon\* will help you complete your order/);
  assert.equal(m.button, 'Chat with Asha');
  assert.ok(m.url.startsWith('https://wa.me/919847011111?text='));
  assert.match(decodeURIComponent(m.url), /Hi Asha, I'd like to buy Premium baby set from Couplo\./);
  const custom = bhHandoffMessage({ staffName: 'Asha', staffPhone: '919847011111', customerName: 'Rahul', message: '{customer}, {name} is waiting for you!' });
  assert.equal(custom.text, 'Rahul, Asha is waiting for you!');
  assert.equal(bhHandoffMessage({ staffName: 'asha@x.com', staffPhone: '919847011111' }).button, 'Chat on WhatsApp');
  assert.equal(bhHandoffMessage({ staffName: 'A', staffPhone: '123' }), null);
  assert.equal(bhWaLink('+91 98470-11111'), 'https://wa.me/919847011111');
});

test('every condition must hold, once per lead', () => {
  const settings = { on: true };
  const ok = { settings, lead: { Id: 1 }, cls: { intent: 'BOOKING' }, text: 'ok', history: [{ role: 'assistant', content: '₹899' }], photoShared: true };
  assert.deepEqual(bhShouldHandOff(ok), { go: true });
  assert.equal(bhShouldHandOff({ ...ok, settings: { on: false } }).reason, 'off');
  assert.equal(bhShouldHandOff({ ...ok, lead: null }).reason, 'no_lead');
  assert.equal(bhShouldHandOff({ ...ok, lead: { Id: 1, Handover: 'Yes' } }).reason, 'already_handed_over');
  assert.equal(bhShouldHandOff({ ...ok, lead: { Id: 1, BuyerHandoffTo: 'asha@x.com' } }).reason, 'already_sent');
  assert.equal(bhShouldHandOff({ ...ok, cls: { intent: 'QUESTION' }, text: 'price?' }).reason, 'no_buying_intent');
  assert.equal(bhShouldHandOff({ ...ok, history: [] }).reason, 'no_details_yet');
  assert.equal(bhShouldHandOff({ ...ok, photoShared: false }).reason, 'no_photo_yet');
});

// D1 stub: answers the "has the business sent a photo" query.
const dbWithPhoto = has => ({ prepare: sql => ({ bind: () => ({ first: async () => (/lead_messages/.test(sql) && has ? { x: 1 } : null), run: async () => ({}), all: async () => ({ results: [] }) }) }) });
const client = (extra = {}) => ({ Id: 7, industry: 'ecommerce', client_name: 'Couplo', authentik_email: 'boss@x.com', team_emails: 'asha@x.com',
  team_names: JSON.stringify({ 'asha@x.com': 'Asha' }), team_whatsapp: JSON.stringify({ 'asha@x.com': '919847011111' }),
  lead_routing: JSON.stringify({ buyerHandoff: { enabled: true } }), ...extra });
const state = { leadId: 1, phone: '919000000001', convId: '55', lead: { Id: 1, Name: 'Rahul', Owner: 'asha@x.com', Phone: '919000000001' },
  activeHistory: [{ role: 'user', content: 'rate?' }, { role: 'assistant', content: 'The baby set is ₹899.' }], stage: 'interested' };

test('worker: a ready buyer gets the button turn — a takeover in the teammate\'s name, stage kept', async () => {
  const turn = await engineBuyerHandoffTurn({ DB: dbWithPhoto(true) }, client(), 7, state, { intent: 'BOOKING' }, "I'll take it");
  assert.ok(turn);
  assert.equal(turn.route, 'buyer_handoff');
  assert.equal(turn.preserveCrmStage, true);
  assert.equal(turn.next, 'interested');
  assert.deepEqual({ ...turn.leadFields, BuyerHandoffAt: 'x' }, { Owner: 'asha@x.com', Handover: 'Yes', HandoverBy: 'asha@x.com', SlaAlerted: 'Yes', BuyerHandoffTo: 'asha@x.com', BuyerHandoffAt: 'x' });
  assert.match(turn.text, /Asha/);
  // what the bot reads on the next message: silent (manual takeover)
  assert.equal(engineManualTakeoverActive({ ...state.lead, ...turn.leadFields }), true);
});

test('worker: no handoff without a photo, for travel, or without a number', async () => {
  assert.equal(await engineBuyerHandoffTurn({ DB: dbWithPhoto(false) }, client(), 7, state, { intent: 'BOOKING' }, "I'll take it"), null);
  assert.equal(await engineBuyerHandoffTurn({ DB: dbWithPhoto(true) }, client({ industry: 'travel' }), 7, state, { intent: 'BOOKING' }, "I'll take it"), null);
  assert.equal(await engineBuyerHandoffTurn({ DB: dbWithPhoto(true) }, client({ team_whatsapp: '{}' }), 7, state, { intent: 'BOOKING' }, "I'll take it"), null);
  assert.equal(await engineBuyerHandoffTurn({ DB: dbWithPhoto(true) }, client({ lead_routing: '{}' }), 7, state, { intent: 'BOOKING' }, "I'll take it"), null);
});
