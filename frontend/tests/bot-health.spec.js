// Settings → Integrations → 🤖 Bot Health Card (bot-health-ui.js) and the clear / re-test / fix-all
// controls added to 🩺 Health Check. Hermetic file:// setup as health-report.spec.js.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dashboardUrl = 'file://' + path.resolve(__dirname, '../dashboard.html');
const WORKER = 'https://leadvyne-api-proxy.leadvyne.workers.dev';

const REPORT = {
  id: 5, ts: '2026-12-04T02:00:00.000Z', trigger: 'daily', status: 'warn', label: 'Needs Attention',
  totals: { total: 2, passed: 1, failed: 0, warnings: 1, not_tested: 0 },
  results: [
    { key: 'bot_repeats', label: 'Repeating Answers', category: 'chatbot', status: 'warn', detail: '2 of 40 repl(ies) in 7 days (5%) — repeated answer' },
    { key: 'bot_robotic', label: 'Human-like Replies', category: 'chatbot', status: 'ok', detail: 'Replies read like a person' },
  ],
  recommendations: [{ key: 'bot_repeats', label: 'Repeating Answers', severity: 'warning', problem: '2 of 40', action: 'Switch on the fix below.' }],
  fixed: [],
};
const CARD = {
  ok: true, bot_on: true, checked_at: REPORT.ts, min_test_hours: 10, max_test_cases: 10,
  score: { score: 84, grade: 'B', grade_label: 'Good', check_score: 80, hour_score: 88, provisional: false },
  hours: { days: 7, window_hours: 168, tested_hours: 25, affected_hours: 3, healthy_hours: 22, healthy_pct: 88, min_test_hours: 10, enough: true,
    affected_by: { repeat: 2, robotic: 1 }, per_day: Array.from({ length: 7 }, (_, i) => ({ day: `2026-11-${28 + i > 30 ? '0' + (i - 2) : 28 + i}`, tested: 3 + i % 2, affected: i === 3 ? 2 : 0 })) },
  kinds: { turns: 40, repeat: 2, robotic: 1 },
  problems: [
    { kind: 'repeat', label: 'repeated answer', count: 2, hours: 2, examples: [{ who: '+971 50 *** 0001', n: 2, reply: 'Our Dubai package is AED 2500.', customer: 'and?', url: 'https://cw.test/app/accounts/1/conversations/9' }] },
    { kind: 'robotic', label: 'robotic wording', count: 1, hours: 1, examples: [{ who: 'chat 4', n: 1, reply: 'As an AI, I cannot call.' }] },
  ],
  checks: [{ key: 'bot_repeats', label: 'Repeating Answers', status: 'warn' }],
  time: { bot_turns: 40, hours_saved: 2, staff_hours: [{ agent: 'asha@acme.com', active_hours: 6 }], staff_total_hours: 6 },
  usage: {
    today: { calls: 10, in_tokens: 20000, out_tokens: 2000, tokens: 22000, cost_usd: 0.003, unpriced_calls: 0 },
    d7: { calls: 70, in_tokens: 140000, out_tokens: 14000, tokens: 154000, cost_usd: 0.021, unpriced_calls: 0 },
    d30: { calls: 300, in_tokens: 6e6, out_tokens: 6e5, tokens: 6.6e6, cost_usd: 1.25, unpriced_calls: 0 },
    by_model: [{ model: 'claude-haiku-5-5', calls: 300, in_tokens: 6e6, out_tokens: 6e5, tokens: 6.6e6, cost_usd: 1.25, unpriced_calls: 0 }],
    by_caller: [{ caller: 'reply', calls: 300, in_tokens: 6e6, out_tokens: 6e5, tokens: 6.6e6, cost_usd: 1.25, unpriced_calls: 0 }],
  },
  usage_note: 'Estimated from the tokens each AI provider reported.',
  staff: [{ agent: 'asha@acme.com', name: 'Asha', messages: 12, writing_score: 78, grade: 'C', polite_pct: 60, median_response_min: 4, replies_timed: 10,
    top_issues: [{ issue: 'one-word reply to a question', n: 2 }], weakest: [{ text: 'ok', score: 70, issues: ['one-word reply to a question'] }] }],
  tests: { cases: [{ id: 1, question: 'visa price?', expect: 'AED 350', forbid: '', last_pass: false, last_reasons: ['missing "AED 350"'], last_reply: 'It is AED 300.', last_run_at: REPORT.ts }], passed: 0, failed: 1 },
};
const FIXES = {
  bot_no_repeat: { check: 'bot_repeats', label: 'Stop repeating answers', desc: 'No repeats.', on: false },
  bot_humanize: { check: 'bot_robotic', label: 'Make replies sound human', desc: 'Human.', on: false },
};

async function boot(page) {
  const calls = [];
  let latest = REPORT;   // the newest saved report, as the Worker keeps it
  await page.route('**/*', async (route) => {
    const req = route.request(), url = req.url();
    if (url.startsWith('file://')) return route.continue();
    if (!url.startsWith(WORKER)) return route.abort();
    const u = new URL(url), p = u.pathname, body = req.postData() ? JSON.parse(req.postData()) : null;
    calls.push({ m: req.method(), p: p + u.search, body });
    if (p === '/health/reports') return route.fulfill({ json: { ok: true, latest, reports: [{ id: 5, ts: REPORT.ts, trigger: 'daily', status: 'warn', label: 'Needs Attention', totals: REPORT.totals }], recurring: [] } });
    if (p === '/health/fixes' && req.method() === 'GET') return route.fulfill({ json: { ok: true, can_edit: true, fixes: FIXES } });
    if (p === '/health/fixes') return route.fulfill({ json: { ok: true, can_edit: true, fixes: { ...FIXES, [body.fix]: { ...FIXES[body.fix], on: body.on } } } });
    if (p === '/health/bot-card') return route.fulfill({ json: CARD });
    if (p === '/health/bot-chat') return route.fulfill({ json: { ok: true, reply: 'The visa is AED 350.', options: [], ms: 1200, flags: [] } });
    if (p === '/health/bot-tests' && req.method() === 'POST') return route.fulfill({ json: { ok: true, cases: [...CARD.tests.cases, { id: 2, question: body.question, expect: body.expect, forbid: '', last_pass: null, last_reasons: [] }] } });
    if (p === '/health/bot-tests/run') return route.fulfill({ json: { ok: true, ran: 1, cases: [{ ...CARD.tests.cases[0], last_pass: true, last_reasons: [] }] } });
    if (p === '/health/clear') {
      latest = { ...REPORT, id: 6, status: 'ok', label: 'Healthy', recommendations: [],
        results: [{ ...REPORT.results[0], status: 'off', detail: 'Cleared until 2026-12-11 — x', cleared: { was: 'warn', by: 'boss@acme.com' } }, REPORT.results[1]] };
      return route.fulfill({ json: { ok: true, cleared: body.keys, report: latest } });
    }
    if (p === '/health/run') return route.fulfill({ json: { ok: true, report: REPORT, results: REPORT.results } });
    if (p === '/health/fix-all') return route.fulfill({ json: { ok: true, switched_on: ['bot_no_repeat', 'bot_humanize'], fixes: FIXES } });
    return route.fulfill({ json: {} });
  });
  await page.goto(dashboardUrl, { waitUntil: 'domcontentloaded' });
  await page.evaluate(() => {
    document.getElementById('app').classList.add('show');
    document.getElementById('gate')?.style.setProperty('display', 'none');
    document.querySelectorAll('.page').forEach((p) => p.classList.add('hidden'));
    document.getElementById('pageAdvanced').classList.remove('hidden');
    // @ts-ignore
    clientId = 7; clientRecord = { Id: 7, client_name: 'Acme Tours' }; sessionToken = 't';
    window.renderHealthResults();
  });
  return calls;
}

test('bot card: grade, test hours, affected hours, problems, usage, team quality and saved tests', async ({ page }) => {
  await boot(page);
  const card = page.locator('#botHealthCard');
  await expect(card).toContainText('Bot grade: Good');
  await expect(card).toContainText('84/100');
  await expect(card).toContainText('Test hours (7 days)25 / min 10');
  await expect(card).toContainText('Affected hours3');
  await expect(card).toContainText('88%');
  await expect(card).toContainText('repeated answer');
  await expect(card).toContainText('Our Dubai package is AED 2500.');
  await expect(card.locator('a[href="https://cw.test/app/accounts/1/conversations/9"]')).toHaveCount(1);
  await expect(card).toContainText('Stop repeating answers');
  await expect(card).toContainText('Hours saved by the bot2 h');
  await expect(card).toContainText('Team hours in the inbox6 h');
  await expect(card).toContainText('$1.25');
  await expect(card).toContainText('claude-haiku-5-5');
  await expect(card).toContainText('Asha');
  await expect(card).toContainText('one-word reply to a question');
  await expect(card).toContainText('visa price?');
  await expect(card).toContainText('missing "AED 350"');
  if (process.env.BH_SHOT) {
    // Manual look only: hide the dashboard's other overlays, show just this card.
    await page.evaluate(() => {
      const keep = document.getElementById('botHealthCard').closest('.card');
      document.body.innerHTML = ''; document.body.appendChild(keep); document.documentElement.style.cssText = 'height:auto;overflow:visible'; document.body.style.cssText = 'padding:16px;max-width:900px;height:auto;overflow:visible';
    });
    await page.locator('#botHealthCard').screenshot({ path: process.env.BH_SHOT });
  }
});

test('bot card: fix switch, fix all, clear, re-test, chat tester and saving a test question', async ({ page }) => {
  const calls = await boot(page);
  const card = page.locator('#botHealthCard');
  await expect(card).toContainText('Bot grade: Good');
  await card.locator('[data-bh-fix="bot_no_repeat"]').check();
  await expect.poll(() => calls.find((c) => c.p === '/health/fixes' && c.m === 'POST')?.body).toEqual({ fix: 'bot_no_repeat', on: true });

  page.once('dialog', (d) => d.accept());
  await card.locator('[data-bh-fixall]').click();
  await expect.poll(() => calls.find((c) => c.p === '/health/fix-all')?.body?.fixes?.sort()).toEqual(['bot_humanize', 'bot_no_repeat']);

  await card.locator('[data-bh-clear="bot_repeats"]').click();
  await expect.poll(() => calls.find((c) => c.p === '/health/clear')?.body).toEqual({ keys: ['bot_repeats'], days: 7 });

  await card.locator('[data-bh-retest="bot_robotic"]').click();
  await expect.poll(() => calls.find((c) => c.p === '/health/run')?.body).toEqual({ keys: ['bot_robotic'] });

  await page.locator('#bhChatIn').fill('How much is the visa?');
  await page.locator('#bhChatIn').press('Enter');
  await expect(page.locator('#bhChatLog')).toContainText('The visa is AED 350.');
  expect(calls.find((c) => c.p === '/health/bot-chat').body).toEqual({ message: 'How much is the visa?', history: [] });

  await card.locator('[data-bh-save]').click();
  await expect(page.locator('#bhTq')).toHaveValue('How much is the visa?');
  await page.locator('#bhTe').fill('AED 350, 5 days');
  await card.locator('[data-bh-tadd]').click();
  await expect.poll(() => calls.find((c) => c.p === '/health/bot-tests' && c.m === 'POST')?.body).toEqual({ question: 'How much is the visa?', expect: 'AED 350\n5 days', forbid: '' });
});

test('health check: clear, re-test and fix all on every open issue', async ({ page }) => {
  const calls = await boot(page);
  const list = page.locator('#intHealthList');
  await expect(list).toContainText('Repeating Answers');
  await expect(list.locator('[data-hr-fixall]')).toHaveCount(1);
  await list.locator('[data-hr-clear="bot_repeats"]').first().click();
  await expect.poll(() => calls.find((c) => c.p === '/health/clear')?.body).toEqual({ keys: ['bot_repeats'], days: 7 });
  await expect(list).toContainText('Cleared · was Warning');
  await expect(page.locator('#intHealthBadge')).toHaveText('Healthy');
  await expect(list.locator('[data-hr-unclear="bot_repeats"]')).toHaveCount(1);
});
