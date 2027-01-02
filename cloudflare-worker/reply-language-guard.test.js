// Reply-language guard: a Malayalam message must never get a Bengali (or other unproven) reply.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { engineGuardReplyLanguage as guard } from './worker.js';

const ml = 'ഡബിൾ സൈസ് മെത്തയുടെ വില എത്രയാണ്?';

test('Malayalam script wins over a wrong classifier guess', () => {
  assert.equal(guard({ userText: ml, history: [], lang: 'bn', fallback: 'en' }), 'ml');
});

test('Malayalam voice transcript wins over a wrong Sarvam label', () => {
  assert.equal(guard({ userText: ml, history: [], lang: 'bn', fallback: 'ml', mediaType: 'voice' }), 'ml');
});

test('Manglish with an unproven Bengali guess becomes Malayalam', () => {
  assert.equal(guard({ userText: 'double size mattress ethra aanu', history: [], lang: 'bn', fallback: 'en' }), 'ml');
});

test('English letters with an unproven guess follow the script the customer has used', () => {
  const history = [{ role: 'user', content: ml }, { role: 'assistant', content: 'ശരി 😊' }];
  assert.equal(guard({ userText: 'price?', history, lang: 'bn', fallback: 'en' }), 'ml');
});

test('no evidence at all falls back to the client default', () => {
  assert.equal(guard({ userText: 'price please', history: [], lang: 'bn', fallback: 'ml' }), 'ml');
});

test('a real Bengali chat keeps Bengali', () => {
  const history = [{ role: 'user', content: 'দাম কত?' }];
  assert.equal(guard({ userText: 'ok', history, lang: 'bn', fallback: 'ml' }), 'bn');
  assert.equal(guard({ userText: 'দাম কত?', history: [], lang: 'ml', fallback: 'ml' }), 'bn');
});

test('asking for a language by name is respected', () => {
  assert.equal(guard({ userText: 'reply in bengali', history: [], lang: 'bn', fallback: 'ml' }), 'bn');
});

test('Hindi / English guesses for English-letter text are left alone', () => {
  assert.equal(guard({ userText: 'kitna hai', history: [], lang: 'hi', fallback: 'ml' }), 'hi');
  assert.equal(guard({ userText: 'what is the price', history: [], lang: 'en', fallback: 'ml' }), 'en');
});
