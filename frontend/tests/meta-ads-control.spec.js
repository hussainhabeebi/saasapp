// Insights → 🎯 Meta Ads (meta-ads-control.js): the five tabs over /meta/ads-control/* — on/off switches
// and the budget editor with the safety limit, scale-a-winner, bulk, history Undo; rules as sentences with
// auto-apply guardrails; the dayparting grid; the monthly limit and pacing; segments and audience attach.
// Worker routes stubbed, UTC browser.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

test.use({ timezoneId: 'UTC' });
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dashboardUrl = 'file://' + path.resolve(__dirname, '../dashboard.html');
const OWNER = 'boss@example.com';
const dayStr = (n) => new Date(Date.now() - n * 86400e3).toISOString().slice(0, 10);
const D = dayStr(1);

const TREE = [
  { id: '110001', name: 'Kerala — chat', status: 'ACTIVE', effective_status: 'ACTIVE', objective: 'OUTCOME_ENGAGEMENT', daily_budget: 2000, lifetime_budget: 0, chat: true,
    adsets: [{ id: '220001', name: 'Couples', campaign_id: '110001', status: 'ACTIVE', effective_status: 'ACTIVE', daily_budget: 0, lifetime_budget: 0, optimization_goal: 'CONVERSATIONS', chat: true,
      custom_audiences: [], excluded_custom_audiences: [],
      ads: [{ id: '330001', name: 'Reel', status: 'ACTIVE', effective_status: 'ACTIVE' }] }] },
  { id: '110002', name: 'Dubai — forms', status: 'ACTIVE', effective_status: 'ACTIVE', objective: 'OUTCOME_LEADS', daily_budget: 0, lifetime_budget: 0, chat: false,
    adsets: [{ id: '220002', name: 'UAE families', campaign_id: '110002', status: 'ACTIVE', effective_status: 'ACTIVE', daily_budget: 1000, lifetime_budget: 0, optimization_goal: 'LEAD_GENERATION', chat: false,
      custom_audiences: [], excluded_custom_audiences: [{ id: '9004', name: 'LeadVyne — Exclude' }], ads: [] }] },
];
const STATE = () => ({
  connected: true, can_edit: true, account_id: '555', account_name: 'Acme Ads', currency: 'INR', tz_offset_min: 0, last_sync_at: new Date().toISOString(),
  config: {
    auto: { enabled: false, max_changes_per_day: 3, cooldown_hours: 72, review_days: 3, auto_undo: true, worse_pct: 20, run_hour: 8 },
    notify: { staff: [], emails: [] },
    schedule: { enabled: false, scope: 'ctwa', campaign_ids: [], grid: Array(7).fill('1'.repeat(24)), holidays: [] },
    budget: { enabled: true, monthly_cap: 100000, warn_pct: 80, pause_at_cap: true, resume_next_month: true, pacing: 'suggest' },
    segments: [], auto_exclude: { enabled: false },
  },
  report: { rules: [{ id: 'r1', enabled: true, metric: 'cost_per_sale', op: 'above', value: 1000, days: 7, min_spend: 500, level: 'adset', action: 'budget_down', pct: 20 }],
    max_change_pct: 30, min_daily_budget: 0, audiences_enabled: true, audience_country: 'IN', audience_ratio: 1 },
  runtime: { schedule_on: true, next_switch: null, sched: 'on', mtd: { month: D.slice(0, 7), spend: 80000, at: new Date().toISOString() },
    pacing: { month: D.slice(0, 7), elapsed: 10, days: 31, expected: 32258, projected: 248000, neededDaily: 952, status: 'over', pct: 80 }, cap_month: '', auto_last: null, errors: {} },
  actions: [{ id: 41, at: `${D}T08:00:00Z`, actor: 'auto-rule', target_type: 'adset', target_id: '220002', target_name: 'UAE families', action: 'budget_down',
    before_json: '{"daily_budget":125000}', after_json: '{"daily_budget":100000}', reason: 'Auto rule r1', status: 'ok' }],
  holds: [], reviews: [],
  audiences: [{ key: 'buyers', name: 'LeadVyne — Buyers (last 180 days)', desc: 'Won leads', audience_id: '9001', size: 140, last_run_at: `${D}T03:00:00Z` },
    { key: 'exclude', name: 'LeadVyne — Exclude: customers, junk, opted out', desc: 'Exclude', audience_id: '9004', size: 300, last_run_at: `${D}T03:00:00Z` }],
});
const DATA = {
  connected: true, account_name: 'Acme Ads', currency: 'INR', tz_offset_min: 0, last_ok_at: new Date().toISOString(), hourly_from: D,
  ads: [{ ad_id: '330001', ad_name: 'Reel', adset_id: '220001', adset_name: 'Couples', campaign_id: '110001', campaign_name: 'Kerala — chat', spend: 5000, meta_leads: 0, meta_chats: 20,
    status: 'ACTIVE', adset_status: 'ACTIVE', campaign_status: 'ACTIVE', adset_budget: 0, campaign_budget: 2000 }],
  ad_days: [{ day: D, ad_id: '330001', spend: 5000, meta_leads: 0, meta_chats: 20 }], hours: [], changes: [], days: [],
};

async function boot(page, { state = STATE(), calls = [], onPost } = {}) {
  await page.route('**/*', (route) => (route.request().url().startsWith('file://') ? route.continue() : route.abort()));
  await page.route('**/meta/ads-report/**', (route) => {
    const p = new URL(route.request().url()).pathname.replace(/^.*\/meta\/ads-report/, '');
    if (p === '/data') return route.fulfill({ json: DATA });
    if (p === '/settings') return route.fulfill({ json: { can_edit: true, connected: true, config: { rules: state.report.rules, purchase_labels: [] }, audiences: [], actions: [] } });
    if (p === '/first-messages') return route.fulfill({ json: { messages: {} } });
    return route.fulfill({ json: { rows: [] } });
  });
  await page.route('**/meta/ads-control/**', (route) => {
    const req = route.request();
    const p = new URL(req.url()).pathname.replace(/^.*\/meta\/ads-control/, '');
    if (req.method() === 'POST') {
      const body = JSON.parse(req.postData() || '{}');
      calls.push({ path: p, body });
      const custom = onPost?.(p, body); if (custom) return route.fulfill(custom);
      if (p === '/config') { Object.assign(state.config, body.config || {}); if (body.report) Object.assign(state.report, body.report); return route.fulfill({ json: { ok: true, config: state.config, report: body.report ? state.report : null } }); }
      if (p === '/action') return route.fulfill({ json: { ok: true, id: 50, name: 'Kerala — chat', before: { status: 'ACTIVE', daily_budget: 200000 }, after: { status: 'PAUSED', daily_budget: 220000 } } });
      if (p === '/pace') return route.fulfill({ json: { ok: true, pct: 30, results: [{ ok: true }, { ok: true }] } });
      if (p === '/audiences/attach') return route.fulfill({ json: { ok: true, results: [{ ok: true }] } });
      return route.fulfill({ json: { ok: true, result: {}, results: [] } });
    }
    if (p === '/state') return route.fulfill({ json: state });
    if (p === '/tree') return route.fulfill({ json: { connected: true, campaigns: JSON.parse(JSON.stringify(TREE)) } });
    if (p === '/audiences') return route.fulfill({ json: { audiences: [{ id: '9001', name: 'LeadVyne — Buyers', size_low: 1000 }, { id: '9004', name: 'LeadVyne — Exclude', size_low: 1000 }] } });
    return route.fulfill({ status: 404, json: {} });
  });
  await page.goto(dashboardUrl, { waitUntil: 'domcontentloaded' });
  await page.evaluate(({ OWNER, D }) => {
    document.getElementById('app').classList.add('show');
    document.getElementById('gate')?.style.setProperty('display', 'none');
    // @ts-ignore
    myEmail = OWNER; clientRecord = { authentik_email: OWNER, client_name: 'Boss', deal_currency: 'INR', industry: 'travel', flow_json: '{}' };
    // @ts-ignore
    _rptOlder.at = Date.now(); _rptOlder.complete = true;
    // @ts-ignore
    allLeads = [
      { Id: 1, Name: 'Buyer', Phone: '9199', AdId: '330001', Stage: 'won', DealValue: '9000', Score: 'Hot', Destination: 'Kerala', CreatedAt: `${D}T10:00:00Z` },
      { Id: 2, Name: 'Asker', Phone: '9198', AdId: '330001', Stage: 'new', Score: 'Hot', Destination: 'Dubai', CreatedAt: `${D}T11:00:00Z` },
      { Id: 3, Name: 'Junk', Phone: '9197', Stage: 'new', Score: 'Hot', Destination: 'Dubai', HandoverOutcome: 'Spam', CreatedAt: `${D}T11:00:00Z` },
    ];
  }, { OWNER, D });
  await page.evaluate(() => { /* @ts-ignore */ navigate('metaads'); });
  await expect(page.locator('.mac-tabs')).toBeVisible();
}

test('Insights menu opens Meta Ads; controls show the live tree with CRM numbers', async ({ page }) => {
  await boot(page);
  await expect(page.locator('#dnMetaadsTab')).toHaveText('🎯 Meta Ads');
  await expect(page.locator('#macKpis')).toContainText('Running campaigns');
  await expect(page.locator('.mac-tbl tbody tr.lvl-campaign')).toHaveCount(2);
  const kerala = page.locator('tr.lvl-campaign', { hasText: 'Kerala — chat' });
  await expect(kerala).toContainText('₹2,000');
  await expect(kerala).toContainText('₹5,000'); // spend from Ads ROI data
  await expect(kerala.locator('.mac-tag.chat')).toBeVisible();
  await kerala.locator('.mac-chev').click();
  await expect(page.locator('tr.lvl-adset', { hasText: 'Couples' })).toContainText('campaign budget');
  await expect(page.locator('.mac-hist').first()).toContainText('Auto rule');
});

test('switch pauses with an Undo bar; budget editor asks to confirm past the limit', async ({ page }) => {
  const calls = [];
  await boot(page, { calls });
  const kerala = page.locator('tr.lvl-campaign', { hasText: 'Kerala — chat' });
  await kerala.locator('.mac-switch').click();
  await expect(page.locator('#macSnack')).toContainText('paused');
  expect(calls.find((c) => c.path === '/action').body).toMatchObject({ target_type: 'campaign', target_id: '110001', action: 'pause' });
  await page.locator('#macSnack button', { hasText: 'Undo' }).click();
  expect(calls.at(-1)).toEqual({ path: '/undo', body: { id: 50 } });

  await kerala.locator('.mac-budget').click();
  await page.locator('#macBudIn').fill('3000');
  await expect(page.locator('#macBudHint')).toContainText('+50% is more than your 30% safety limit');
  await page.locator('#macBudConfirm').check();
  await page.locator('#macBudSave').click();
  const save = calls.filter((c) => c.path === '/action').at(-1).body;
  expect(save).toMatchObject({ action: 'set_budget', value: 3000, confirm: true });
  await expect(page.locator('#macPop')).toHaveCount(0);
});

test('scale a winner copies the ad set with a new budget; bulk pauses the selection', async ({ page }) => {
  const calls = [];
  await boot(page, { calls });
  await page.locator('#macBody button', { hasText: 'Expand all' }).click();
  await page.locator('tr.lvl-adset', { hasText: 'UAE families' }).locator('button', { hasText: 'Scale' }).click();
  await page.locator('#macScaleBud').fill('1500');
  await page.locator('#macScaleSt').selectOption('ACTIVE');
  await page.locator('#macScaleGo').click();
  expect(calls.find((c) => c.body.action === 'duplicate').body).toMatchObject({ target_id: '220002', value: 1500, status_option: 'ACTIVE' });

  page.on('dialog', (d) => d.accept());
  await page.locator('tr.lvl-campaign', { hasText: 'Dubai' }).locator('input[type=checkbox]').first().check();
  await expect(page.locator('.mac-bulk')).toContainText('1 selected');
  await page.locator('.mac-bulk button', { hasText: 'Pause' }).click();
  await expect.poll(() => calls.find((c) => c.path === '/bulk')?.body.items).toEqual([{ target_type: 'campaign', target_id: '110002', action: 'pause', reason: 'Controls (bulk)' }]);
});

test('rules: sentence editor saves, auto-apply guardrails save with the safety limit', async ({ page }) => {
  const calls = [];
  await boot(page, { calls });
  await page.locator('.mac-tabs button', { hasText: 'Rules' }).click();
  await expect(page.locator('.mac-rule')).toHaveCount(1);
  await page.locator('.mac-rule input[type=number]').first().fill('2500');
  await page.locator('.mac-rule input[type=number]').first().dispatchEvent('change');
  await expect.poll(() => calls.find((c) => c.path === '/config' && c.body.report?.rules)?.body.report.rules[0].value).toBe(2500);
  await page.locator('#macAutoMax').fill('2');
  await page.locator('#macAutoMax').dispatchEvent('change');
  await page.locator('label.mac-switch:has(#macAutoOn)').click();
  await expect.poll(() => calls.filter((c) => c.path === '/config' && c.body.config?.auto).at(-1)?.body.config.auto).toMatchObject({ enabled: true, max_changes_per_day: 2 });
  await expect(page.locator('.mac-card', { hasText: 'Apply automatically' })).toContainText('checks every day at 08:00');
  expect(calls.filter((c) => c.body.report?.max_change_pct).at(-1).body.report.max_change_pct).toBe(30);
});

test('schedule: preset, drag-paint, holidays, save sends the grid', async ({ page }) => {
  const calls = [];
  await boot(page, { calls });
  await page.locator('.mac-tabs button', { hasText: 'Schedule' }).click();
  await page.locator('.mac-chip', { hasText: 'Mon–Sat 9–19' }).click();
  // Paint Monday 20:00–22:00 on by dragging.
  const a = await page.locator('#macGrid .c[data-d="1"][data-h="20"]').boundingBox();
  const b = await page.locator('#macGrid .c[data-d="1"][data-h="22"]').boundingBox();
  await page.mouse.move(a.x + 5, a.y + 5); await page.mouse.down(); await page.mouse.move(b.x + 5, b.y + 5, { steps: 6 }); await page.mouse.up();
  await expect(page.locator('#macGrid .c[data-d="1"][data-h="21"]')).toHaveClass(/on/);
  await page.locator('label.mac-switch:has(#macSchedOn)').click();
  const sent = calls.filter((c) => c.path === '/config').at(-1).body.config.schedule;
  expect(sent.enabled).toBe(true);
  expect(sent.grid[0]).toBe('0'.repeat(24));
  expect(sent.grid[1]).toBe('0'.repeat(9) + '1'.repeat(10) + '0' + '111' + '0');
  await page.locator('#macHolIn').fill('2026-12-25');
  await page.locator('#macBody button', { hasText: /^Add$/ }).click();
  await expect.poll(() => calls.filter((c) => c.path === '/config').at(-1).body.config.schedule.holidays).toEqual(['2026-12-25']);
});

test('budget: ring, pacing numbers and the suggested cut', async ({ page }) => {
  const calls = [];
  await boot(page, { calls });
  await page.locator('.mac-tabs button', { hasText: 'Budget' }).click();
  await expect(page.locator('.mac-ring')).toContainText('80%');
  await expect(page.locator('#macBody')).toContainText('Running hot');
  await expect(page.locator('#macBody')).toContainText('₹248,000');
  page.on('dialog', (d) => d.accept());
  await page.locator('#macBody button', { hasText: /Apply \d+% cut/ }).click();
  await expect.poll(() => calls.some((c) => c.path === '/pace')).toBe(true);
});

test('audiences: segment builder counts leads live, saves and uploads; attach exclude to ad sets', async ({ page }) => {
  const calls = [];
  await boot(page, { calls });
  await page.locator('.mac-tabs button', { hasText: 'Audiences' }).click();
  await page.locator('#macBody button', { hasText: 'New segment' }).click();
  await page.locator('#macBody input[placeholder^="e.g. Dubai"]').fill('Dubai hot');
  await page.locator('#macBody input[placeholder^="Dubai, Umrah"]').fill('dubai');
  await expect(page.locator('#macSegN')).toHaveText('1 leads match'); // junk never counts
  await page.locator('#macBody button', { hasText: 'Save segment' }).click();
  await expect.poll(() => calls.find((c) => c.path === '/config' && c.body.config?.segments)?.body.config.segments[0]).toMatchObject({ name: 'Dubai hot', text: 'dubai', buyers: 'exclude' });
  await expect.poll(() => calls.find((c) => c.path === '/run')?.body.what).toBe('segments');

  await expect(page.locator('#macAttAud option')).toHaveCount(3);
  await page.locator('#macAttAud').selectOption('9004');
  await page.locator('#macBody label', { hasText: 'Couples' }).locator('input[type=checkbox]').check();
  page.on('dialog', (d) => d.accept());
  await page.locator('.mac-card', { hasText: 'Put an audience on ad sets' }).locator('button', { hasText: 'Apply' }).click();
  await expect.poll(() => calls.find((c) => c.path === '/audiences/attach')?.body).toMatchObject({ audience_id: '9004', adset_ids: ['220001'], mode: 'exclude' });
});

test('view only for staff; not connected shows the connect card', async ({ page }) => {
  const st = STATE(); st.can_edit = false;
  await boot(page, { state: st });
  await expect(page.locator('#macBody')).toContainText('View only');
  await expect(page.locator('tr.lvl-campaign .mac-switch input').first()).toBeDisabled();
  const st2 = STATE(); st2.connected = false;
  await page.evaluate(() => { /* @ts-ignore */ _mac.state = null; });
  await page.unroute('**/meta/ads-control/**');
  await page.route('**/meta/ads-control/**', (route) => route.fulfill({ json: route.request().url().includes('/state') ? st2 : { connected: false, campaigns: [] } }));
  await page.evaluate(() => { /* @ts-ignore */ renderMetaAds(true); });
  await expect(page.locator('#macBody')).toContainText('Connect your Meta ad account');
});
