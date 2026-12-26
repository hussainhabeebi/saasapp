// Admin console: named admin accounts and roles, the role check on every /admin/* call, the admin
// activity log, and the usage / growth reports. NocoDB stubbed, D1 in memory.
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import worker from './worker.js';
import { adminRoleAllows, adminSafeEqual, adminHashPassword, adminVerifyPassword, adminActivitySummary, adminActivityClientId,
  adminGrowthFromEvents, adminBillingMovement, adminPasswordProblem, adminGeneratePassword, adminShouldLog } from './admin-console.js';

class D1Statement {
  constructor(db, sql, args = []) { this.db = db; this.sql = sql; this.args = args; }
  bind(...args) { return new D1Statement(this.db, this.sql, args); }
  async run() { const r = this.db.prepare(this.sql).run(...this.args); return { success: true, meta: { last_row_id: Number(r.lastInsertRowid), changes: r.changes } }; }
  async first() { return this.db.prepare(this.sql).get(...this.args) || null; }
  async all() { return { results: this.db.prepare(this.sql).all(...this.args) }; }
}
class D1Database { constructor() { this.db = new DatabaseSync(':memory:'); } prepare(sql) { return new D1Statement(this.db, sql); } async batch(s) { return Promise.all(s.map(x => x.run())); } }

describe('rules', () => {
  test('roles: owner everything, support no billing/deletes, finance billing only, reads for all', () => {
    assert.equal(adminRoleAllows('owner', 'POST', '/admin/clients/delete'), true);
    assert.equal(adminRoleAllows('owner', 'POST', '/admin/team'), true);
    assert.match(adminRoleAllows('support', 'POST', '/admin/clients/delete'), /owner/);
    assert.match(adminRoleAllows('support', 'POST', '/admin/billing/manual-plan'), /cannot change billing/);
    assert.match(adminRoleAllows('support', 'POST', '/admin/billing-reset-anchor'), /cannot change billing/);
    assert.equal(adminRoleAllows('support', 'PATCH', '/admin/nocodb/api/v2/tables/x/records'), true);
    assert.match(adminRoleAllows('support', 'DELETE', '/admin/nocodb/api/v2/tables/x/records'), /owner/);
    assert.equal(adminRoleAllows('support', 'POST', '/admin/clients/impersonate'), true);
    assert.equal(adminRoleAllows('finance', 'POST', '/admin/razorpay/plans/import'), true);
    assert.match(adminRoleAllows('finance', 'PATCH', '/admin/nocodb/api/v2/tables/x/records'), /billing and plans only/);
    assert.match(adminRoleAllows('finance', 'POST', '/admin/clients/impersonate'), /billing and plans only/);
    for (const r of ['support', 'finance']) {
      assert.equal(adminRoleAllows(r, 'GET', '/admin/billing/overview'), true);
      assert.equal(adminRoleAllows(r, 'POST', '/admin/clients/lead-counts'), true, 'read-like POST');
      assert.equal(adminRoleAllows(r, 'POST', '/admin/clients/notes'), true);
      assert.equal(adminRoleAllows(r, 'POST', '/admin/me/password'), true);
      assert.match(adminRoleAllows(r, 'GET', '/admin/team'), /owner/);
    }
    assert.match(adminRoleAllows('king', 'GET', '/admin/me'), /Unknown/);
  });
  test('constant-time compare, password hashing and rules', async () => {
    assert.equal(adminSafeEqual('abc', 'abc'), true);
    assert.equal(adminSafeEqual('abc', 'abd'), false);
    assert.equal(adminSafeEqual('abc', 'abcd'), false);
    assert.equal(adminSafeEqual('', ''), true);
    const h = await adminHashPassword('correct horse 1');
    assert.match(h, /^pbkdf2\$100000\$/);
    assert.equal(await adminVerifyPassword('correct horse 1', h), true);
    assert.equal(await adminVerifyPassword('correct horse 2', h), false);
    assert.notEqual(await adminHashPassword('correct horse 1'), h, 'salted');
    assert.match(adminPasswordProblem('short1'), /10 characters/);
    assert.match(adminPasswordProblem('onlyletterslong'), /number/);
    assert.equal(adminPasswordProblem(adminGeneratePassword()), null);
  });
  test('activity summaries never include secrets and find the client', () => {
    assert.equal(adminActivitySummary('PATCH', '/admin/nocodb/api/v2/tables/mxl33bg4wi70fqj/records', { Id: 4, active: 'No' }), 'Suspended the client');
    assert.equal(adminActivitySummary('PATCH', '/admin/nocodb/api/v2/tables/mxl33bg4wi70fqj/records', { Id: 4, client_name: 'X', plan_tier: 'basic', chatwoot_token: 's' }), 'Edited the client: client_name, plan_tier');
    assert.equal(adminActivitySummary('POST', '/admin/clients/users/set-password', { client_id: 2, email: 'a@x.com', password: 'p' }), 'Users: set password a@x.com');
    assert.equal(adminActivitySummary('POST', '/admin/ai-reply', { client_id: 2, action: 'extend', days: 7 }), 'AI Reply: extend +7 days');
    assert.equal(adminActivitySummary('POST', '/admin/clients/notes', { client_ids: [1, 2], add_tag: 'vip' }), 'Added tag “vip” for 2 clients');
    assert.equal(adminActivityClientId('/admin/nocodb/api/v2/tables/mxl33bg4wi70fqj/records', { Id: 4 }), 4);
    assert.equal(adminActivityClientId('/admin/ai-reply', { client_id: '9' }), 9);
    assert.equal(adminShouldLog('GET', '/admin/clients/insights'), false);
    assert.equal(adminShouldLog('POST', '/admin/clients/lead-counts'), false);
    assert.equal(adminShouldLog('POST', '/admin/clients/delete'), true);
  });
  test('growth: new / churn / failed payments per month, created+activated counted once', () => {
    assert.equal(adminBillingMovement('customer.subscription.deleted'), 'churn');
    assert.equal(adminBillingMovement('invoice.payment_failed'), 'failed_payment');
    assert.equal(adminBillingMovement('foo.bar'), null);
    const now = new Date('2026-12-15T00:00:00Z');
    const months = adminGrowthFromEvents([
      { event_type: 'customer.subscription.created', client_id: 1, created_at: '2026-11-02T00:00:00Z' },
      { event_type: 'subscription.activated', client_id: 1, created_at: '2026-11-03T00:00:00Z' },
      { event_type: 'subscription.activated', client_id: 2, created_at: '2026-12-01T00:00:00Z' },
      { event_type: 'customer.subscription.deleted', client_id: 3, created_at: '2026-12-04T00:00:00Z' },
      { event_type: 'invoice.payment_failed', client_id: 4, created_at: '2026-12-05T00:00:00Z' },
      { event_type: 'invoice.paid', client_id: 2, amount: 99900, currency: 'INR', created_at: '2026-12-06T00:00:00Z' },
      { event_type: 'cancel.feedback', client_id: 3, note: 'Too expensive', created_at: '2026-12-04T00:00:00Z' },
      { event_type: 'subscription.activated', client_id: 9, created_at: '2025-01-01T00:00:00Z' },
    ], 2, now);
    assert.deepEqual(months.map(m => [m.month, m.new, m.churn, m.failed_payment, m.payments]), [['2026-11', 1, 0, 0, 0], ['2026-12', 1, 1, 1, 1]]);
    assert.deepEqual(months[1].revenue, { INR: 99900 });
    assert.equal(months[1].cancel_reasons[0].note, 'Too expensive');
  });
});

// ── Worker routes ────────────────────────────────────────────────────────────
let env;
const realFetch = globalThis.fetch;
const call = async (path, { method = 'GET', token, body } = {}) => {
  const r = await worker.fetch(new Request('https://w.test' + path, { method, headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), 'Content-Type': 'application/json' }, body: method === 'GET' ? undefined : JSON.stringify(body || {}) }), env, {});
  return { status: r.status, data: await r.json().catch(() => ({})) };
};
const login = async (body) => (await call('/admin/login', { method: 'POST', body })).data.session_token;

beforeEach(() => {
  env = { DB: new D1Database(), SESSION_SIGNING_KEY: 'k', ADMIN_PASSCODE: 'master-pass-1', NOCODB_BASE: 'https://nc.test', NOCODB_TOKEN: 'nc' };
  globalThis.fetch = async (url) => {
    url = String(url);
    if (url.startsWith('https://nc.test')) return new Response(JSON.stringify({ list: [{ Id: 4, client_name: 'Acme' }], pageInfo: { isLastPage: true } }), { status: 200 });
    return new Response('{}', { status: 404 });
  };
});
afterEach(() => { globalThis.fetch = realFetch; });

describe('routes', () => {
  test('passcode sign-in is the owner; wrong passcode refused and logged', async () => {
    assert.equal((await call('/admin/login', { method: 'POST', body: { passcode: 'nope' } })).status, 401);
    const t = await login({ passcode: 'master-pass-1' });
    const me = await call('/admin/me', { token: t });
    assert.equal(me.status, 200);
    assert.equal(me.data.admin.role, 'owner');
    assert.equal(me.data.admin.via, 'passcode');
    const act = await call('/admin/activity', { token: t });
    assert.deepEqual(act.data.items.map(i => [i.summary, i.status]), [['Signed in with the master passcode', 200], ['Failed sign-in (master passcode)', 401]]);
  });

  test('owner creates a support admin who signs in, is limited by role, and whose changes are logged', async () => {
    const owner = await login({ passcode: 'master-pass-1' });
    const made = await call('/admin/team', { method: 'POST', token: owner, body: { action: 'create', email: 'Sara@X.com', name: 'Sara', role: 'support' } });
    assert.equal(made.status, 200);
    assert.equal(made.data.admin.email, 'sara@x.com');
    assert.ok(made.data.password, 'generated password shown once');
    assert.equal((await call('/admin/team', { method: 'POST', token: owner, body: { action: 'create', email: 'sara@x.com', role: 'owner' } })).status, 409);

    assert.equal((await call('/admin/login', { method: 'POST', body: { email: 'sara@x.com', password: 'wrong-pass-1' } })).status, 401);
    const sara = await login({ email: 'sara@x.com', password: made.data.password });
    assert.ok(sara);
    assert.equal((await call('/admin/me', { token: sara })).data.admin.role, 'support');

    // Allowed: notes. Refused: delete, billing, admin accounts.
    assert.equal((await call('/admin/clients/notes', { method: 'POST', token: sara, body: { client_id: 4, notes: 'Called them' } })).status, 200);
    const del = await call('/admin/clients/delete', { method: 'POST', token: sara, body: { client_id: 4, confirm_name: 'Acme' } });
    assert.equal(del.status, 403);
    assert.match(del.data.error, /owner/);
    assert.equal((await call('/admin/billing-reset-anchor', { method: 'POST', token: sara, body: { client_id: 4 } })).status, 403);
    assert.equal((await call('/admin/team', { token: sara })).status, 403);

    const log = (await call('/admin/activity?client_id=4', { token: owner })).data.items;
    assert.deepEqual(log.map(i => [i.actor, i.summary, i.status]), [
      ['sara@x.com', 'Reset the billing cycle', 403],
      ['sara@x.com', 'Deleted the client', 403],
      ['sara@x.com', 'Changed notes or tags', 200],
    ]);

    // Deactivated: the session stops working at once.
    assert.equal((await call('/admin/team', { method: 'POST', token: owner, body: { action: 'update', email: 'sara@x.com', active: false } })).status, 200);
    assert.equal((await call('/admin/me', { token: sara })).status, 401);
    assert.equal((await call('/admin/login', { method: 'POST', body: { email: 'sara@x.com', password: made.data.password } })).status, 401);
  });

  test('finance can read clients but not change them; role change applies at once', async () => {
    const owner = await login({ passcode: 'master-pass-1' });
    await call('/admin/team', { method: 'POST', token: owner, body: { action: 'create', email: 'fin@x.com', role: 'finance', password: 'money-matters-9' } });
    const fin = await login({ email: 'fin@x.com', password: 'money-matters-9' });
    assert.equal((await call('/admin/nocodb/api/v2/tables/mxl33bg4wi70fqj/records', { token: fin })).status, 200);
    assert.equal((await call('/admin/nocodb/api/v2/tables/mxl33bg4wi70fqj/records', { method: 'PATCH', token: fin, body: { Id: 4, active: 'No' } })).status, 403);
    await call('/admin/team', { method: 'POST', token: owner, body: { action: 'update', email: 'fin@x.com', role: 'support' } });
    assert.equal((await call('/admin/nocodb/api/v2/tables/mxl33bg4wi70fqj/records', { method: 'PATCH', token: fin, body: { Id: 4, active: 'No' } })).status, 200);
    const last = (await call('/admin/activity', { token: owner })).data.items[0];
    assert.equal(last.summary, 'Suspended the client');
    assert.equal(last.client_id, 4);
  });

  test('own password change, and an admin cannot demote themselves', async () => {
    const owner = await login({ passcode: 'master-pass-1' });
    await call('/admin/team', { method: 'POST', token: owner, body: { action: 'create', email: 'boss@x.com', role: 'owner', password: 'first-pass-11' } });
    const boss = await login({ email: 'boss@x.com', password: 'first-pass-11' });
    assert.equal((await call('/admin/me/password', { method: 'POST', token: boss, body: { current: 'bad', next: 'second-pass-22' } })).status, 400);
    assert.equal((await call('/admin/me/password', { method: 'POST', token: boss, body: { current: 'first-pass-11', next: 'second-pass-22' } })).status, 200);
    assert.ok(await login({ email: 'boss@x.com', password: 'second-pass-22' }));
    assert.equal((await call('/admin/team', { method: 'POST', token: boss, body: { action: 'update', email: 'boss@x.com', role: 'support' } })).status, 409);
    assert.equal((await call('/admin/me/password', { method: 'POST', token: owner, body: { current: 'x', next: 'y' } })).status, 409, 'passcode is a Worker secret');
  });

  test('usage report: AI cost, bot replies and template sends per client', async () => {
    const owner = await login({ passcode: 'master-pass-1' });
    const day = new Date().toISOString().slice(0, 10), ts = new Date().toISOString();
    const db = env.DB.db;
    db.exec(`CREATE TABLE ai_usage_daily (client_id INTEGER, day TEXT, model TEXT, caller TEXT, calls INTEGER, in_tokens INTEGER, out_tokens INTEGER)`);
    db.exec(`CREATE TABLE bot_reply_log (id INTEGER PRIMARY KEY, client_id INTEGER, ok INTEGER, created_at TEXT)`);
    db.exec(`CREATE TABLE wa_template_sends (id INTEGER PRIMARY KEY, client_id INTEGER, created_at TEXT)`);
    db.prepare(`INSERT INTO ai_usage_daily VALUES (4,?, 'gemini-2.5-flash','engine',10,1000000,100000)`).run(day);
    db.prepare(`INSERT INTO bot_reply_log (client_id, ok, created_at) VALUES (4,1,?),(4,0,?)`).run(ts, ts);
    db.prepare(`INSERT INTO wa_template_sends (client_id, created_at) VALUES (5,?)`).run(ts);
    const r = await call('/admin/reports/usage?days=30', { token: owner });
    assert.equal(r.status, 200);
    assert.equal(r.data.clients[4].ai_calls, 10);
    assert.equal(r.data.clients[4].ai_cost_usd, 0.55);
    assert.equal(r.data.clients[4].bot_replies, 2);
    assert.equal(r.data.clients[4].bot_failed, 1);
    assert.equal(r.data.clients[5].template_sends, 1);
    assert.equal(r.data.totals.ai_tokens, 1100000);
  });

  test('no session: admin routes still answer 401 themselves', async () => {
    assert.equal((await call('/admin/me')).status, 401);
    assert.equal((await call('/admin/clients/notes')).status, 401);
  });
});
