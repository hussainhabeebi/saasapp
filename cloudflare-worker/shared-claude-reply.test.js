// Main customer replies: shared Claude Haiku 5.5 first, shared Gemini as the backup.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { engineCallLlm, engineSharedClaudeReplyOn, ENGINE_CLAUDE_REPLY_MODEL } from './worker.js';

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

// Records every AI call; `claude` / `gemini` decide what each provider answers.
function mockAi({ claude, gemini }) {
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    if (u.startsWith('https://api.anthropic.com/')) {
      const body = JSON.parse(init.body);
      calls.push({ to: 'claude', body, headers: init.headers });
      return claude(body);
    }
    if (u.includes('generativelanguage.googleapis.com')) {
      calls.push({ to: 'gemini' });
      return gemini();
    }
    calls.push({ to: 'other', url: u });
    return new Response('{}', { status: 200 });
  };
  return calls;
}
const claudeText = t => () => Response.json({ content: [{ type: 'text', text: t }], stop_reason: 'end_turn' });
const geminiText = t => () => Response.json({ candidates: [{ content: { parts: [{ text: t }] }, finishReason: 'STOP' }] });
const SYS = 'You are the WhatsApp assistant of Couplo, a baby clothing shop. The baby set is ₹899.';

test('Claude Haiku 5.5 answers when the Worker has the shared key', async () => {
  const calls = mockAi({ claude: claudeText('It’s ₹899 with free delivery.'), gemini: geminiText('gemini reply') });
  const reply = await engineCallLlm({ ANTHROPIC_API_KEY: 'k', GEMINI_API_KEY: 'g' }, { Id: 7 }, SYS, 'rate of baby set?', 300);
  assert.equal(reply, 'It’s ₹899 with free delivery.');
  assert.deepEqual(calls.map(c => c.to), ['claude']);
  assert.equal(calls[0].body.model, ENGINE_CLAUDE_REPLY_MODEL);
  assert.equal(calls[0].body.system, SYS);
  assert.equal(calls[0].body.temperature, undefined);
  assert.deepEqual(calls[0].body.output_config, { effort: 'low' });
});

test('Gemini answers when Claude fails, is overloaded or declines', async () => {
  for (const claude of [
    () => new Response('{"error":{"message":"overloaded"}}', { status: 529 }),
    () => Response.json({ content: [], stop_reason: 'refusal' }),
    () => Response.json({ content: [{ type: 'text', text: '' }], stop_reason: 'end_turn' }),
    () => { throw new Error('network down'); },
  ]) {
    const calls = mockAi({ claude, gemini: geminiText('Yes, ₹899.') });
    const reply = await engineCallLlm({ ANTHROPIC_API_KEY: 'k', GEMINI_API_KEY: 'g' }, { Id: 7 }, SYS, 'price?', 300);
    assert.equal(reply, 'Yes, ₹899.');
    assert.deepEqual(calls.map(c => c.to).filter(t => t !== 'other'), ['claude', 'gemini']);
  }
});

test('no shared Claude key, or REPLY_AI=gemini → Gemini only, as before', async () => {
  for (const env of [{ GEMINI_API_KEY: 'g' }, { ANTHROPIC_API_KEY: 'k', GEMINI_API_KEY: 'g', REPLY_AI: 'Gemini' }]) {
    const calls = mockAi({ claude: claudeText('claude'), gemini: geminiText('From Gemini') });
    assert.equal(await engineCallLlm(env, { Id: 7 }, SYS, 'price?', 300), 'From Gemini');
    assert.deepEqual(calls.map(c => c.to).filter(t => t !== 'other'), ['gemini']);
  }
  assert.equal(engineSharedClaudeReplyOn({ ANTHROPIC_API_KEY: 'k' }), true);
  assert.equal(engineSharedClaudeReplyOn({ ANTHROPIC_API_KEY: 'k', REPLY_AI: 'claude' }), true);
  assert.equal(engineSharedClaudeReplyOn({}), false);
});
