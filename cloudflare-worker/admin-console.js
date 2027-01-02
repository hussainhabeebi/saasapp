import {onceForKey} from './isolate-once.js';
/* ── Leadvyne Admin console: named admin accounts, roles, the admin activity log and reports ──
   Used by admin.html. Everything here sits behind the admin session that /admin/login signs.

   • Sign-in — either a named admin account (email + password, D1 admin_users, PBKDF2 hash) or the
     master ADMIN_PASSCODE Worker secret, kept as the break-glass "owner" login. The passcode is
     compared in constant time; /admin/login is rate limited in worker.js (RATE_LIMIT_RULES).
   • Roles — owner (everything), support (clients, users, health, WhatsApp; no billing changes, no
     deletes, no admin accounts) and finance (billing and plans; read-only on clients). Checked once
     for every /admin/* call by adminConsoleGuard, before the route's own handler runs, and read from
     D1 on each call so a role change or a deactivation takes effect at once.
   • Activity log — every admin change (any /admin/* call that is not a read) is written to D1
     admin_activity with who, what, which client and the result. Request bodies are never stored:
     only a one-line summary (adminActivitySummary) that leaves passwords and secrets out.
   • Reports — usage and AI cost per account (ai_usage_daily, bot_reply_log, wa_template_sends) and
     subscription movement per month (billing_events). */

export const ADMIN_ROLES = {
  owner: {label: 'Owner', note: 'Everything, including admin accounts, deleting clients and billing.'},
  support: {label: 'Support', note: 'Clients, their users, health checks, WhatsApp and AI switches. No billing changes, no deletes.'},
  finance: {label: 'Finance', note: 'Billing, plans and reports. Can look at clients but not change them.'},
};
const ADMIN_SESSION_TTL_SECONDS = 7 * 24 * 3600;
const PBKDF2_ITERATIONS = 100000; // the most Cloudflare Workers allow

// ── Small helpers ──────────────────────────────────────────────────────────────────────────────
const enc = new TextEncoder();
const b64 = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
export const adminEmail = v => String(v || '').trim().toLowerCase();
const isEmail = v => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);

// Constant-time string comparison: the time taken does not depend on where the strings differ.
export function adminSafeEqual(a, b) {
  const x = enc.encode(String(a ?? '')), y = enc.encode(String(b ?? ''));
  let diff = x.length ^ y.length;
  const n = Math.max(x.length, y.length);
  for (let i = 0; i < n; i++) diff |= (x[i % (x.length || 1)] || 0) ^ (y[i % (y.length || 1)] || 0);
  return diff === 0 && x.length === y.length;
}

export async function adminHashPassword(password, saltB64) {
  const salt = saltB64 ? unb64(saltB64) : crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', enc.encode(String(password)), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({name: 'PBKDF2', hash: 'SHA-256', salt, iterations: PBKDF2_ITERATIONS}, key, 256);
  return `pbkdf2$${PBKDF2_ITERATIONS}$${b64(salt)}$${b64(bits)}`;
}
export async function adminVerifyPassword(password, stored) {
  const [kind, iter, salt, hash] = String(stored || '').split('$');
  if (kind !== 'pbkdf2' || !salt || !hash || Number(iter) !== PBKDF2_ITERATIONS) return false;
  const again = await adminHashPassword(password, salt);
  return adminSafeEqual(again.split('$')[3], hash);
}
export function adminPasswordProblem(pw) {
  const s = String(pw || '');
  if (s.length < 10) return 'Use at least 10 characters.';
  if (!/[a-z]/i.test(s) || !/\d/.test(s)) return 'Use letters and at least one number.';
  return null;
}
export function adminGeneratePassword() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  const r = crypto.getRandomValues(new Uint8Array(14));
  let out = '';
  for (const n of r) out += chars[n % chars.length];
  return out.slice(0, 4) + '-' + out.slice(4, 9) + '-' + out.slice(9) + '7';
}

// ── Roles ──────────────────────────────────────────────────────────────────────────────────────
// POSTs that only read.
const READ_LIKE = new Set(['/admin/clients/lead-counts']);
const OWNER_ONLY = [/^\/admin\/team(\/|$)/, /^\/admin\/clients\/delete$/, /^\/admin\/backfill-engine-webhooks$/];
const BILLING = [/^\/admin\/billing\//, /^\/admin\/razorpay\//, /^\/admin\/billing-refresh$/, /^\/admin\/billing-portal-link$/, /^\/admin\/billing-reset-anchor$/];
const ANY_ROLE_WRITES = [/^\/admin\/me\//, /^\/admin\/clients\/notes$/];

// true when the role may make this call, otherwise the reason it may not.
export function adminRoleAllows(role, method, path) {
  const r = ADMIN_ROLES[role] ? role : null;
  if (!r) return 'Unknown admin role.';
  if (r === 'owner') return true;
  const p = String(path || '');
  if (/^\/admin\/team(\/|$)/.test(p)) return 'Only an owner can manage admin accounts.';
  const read = method === 'GET' || method === 'HEAD' || READ_LIKE.has(p);
  if (read) return true;
  if (ANY_ROLE_WRITES.some(x => x.test(p))) return true;
  if (OWNER_ONLY.some(x => x.test(p))) return 'Only an owner can do this.';
  if (p.startsWith('/admin/nocodb/') && method === 'DELETE') return 'Only an owner can delete records.';
  const billing = BILLING.some(x => x.test(p));
  if (r === 'finance') return billing ? true : 'Finance admins can change billing and plans only.';
  if (r === 'support') return billing ? 'Support admins cannot change billing. Ask a finance admin or an owner.' : true;
  return 'Not allowed.';
}

// ── Schema ─────────────────────────────────────────────────────────────────────────────────────
const _ready = new WeakMap();
export async function adminConsoleEnsure(env) {
  if (!env?.DB) return false;
  return onceForKey(_ready, env.DB, ()=>(async () => {
    await env.DB.prepare(`CREATE TABLE IF NOT EXISTS admin_users (email TEXT PRIMARY KEY, name TEXT, role TEXT NOT NULL, pass_hash TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, created_at TEXT, created_by TEXT, last_login_at TEXT, password_changed_at TEXT)`).run();
    await env.DB.prepare(`CREATE TABLE IF NOT EXISTS admin_activity (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, actor TEXT, actor_name TEXT, role TEXT, method TEXT, path TEXT, client_id INTEGER, status INTEGER, summary TEXT, ip TEXT)`).run();
    await env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_admin_activity_client ON admin_activity(client_id, id DESC)`).run();
    await env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_admin_activity_actor ON admin_activity(actor, id DESC)`).run();
    return true;
  })().catch(e => { _ready.delete(env.DB); console.error('[admin-console] schema', e?.message || e); return false; }));
}

// ── Sessions ───────────────────────────────────────────────────────────────────────────────────
// {role:'admin'} is what every existing admin route checks (requireAdminSession in worker.js).
// sub/name/arole say who it is; a session with no arole is an older passcode session (owner).
export async function adminSignSession(env, deps, who) {
  const payload = {role: 'admin', sub: who.email, name: who.name || '', arole: who.role, via: who.via,
    exp: Math.floor(Date.now() / 1000) + (who.via === 'account' ? ADMIN_SESSION_TTL_SECONDS : deps.SESSION_TTL_SECONDS)};
  const body = btoa(unescape(encodeURIComponent(JSON.stringify(payload))));
  return `${body}.${await deps.hmacSignB64(env, body)}`;
}
export async function adminSessionPayload(request, env, deps) {
  const auth = request.headers.get('Authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  const [body, sig] = token.split('.');
  if (!body || !sig || !env.SESSION_SIGNING_KEY) return null;
  if (!adminSafeEqual(await deps.hmacSignB64(env, body), sig)) return null;
  let p;
  try { p = JSON.parse(decodeURIComponent(escape(atob(body)))); } catch (e) { return null; }
  if (p.role !== 'admin' || !p.exp || p.exp < Math.floor(Date.now() / 1000)) return null;
  return p;
}
// Who is calling, with the role as it is in D1 now. null = no admin session; {deny} = refused.
export async function adminWho(request, env, deps) {
  const p = await adminSessionPayload(request, env, deps);
  if (!p) return null;
  if (p.via !== 'account') return {email: p.sub || 'passcode', name: p.name || 'Master passcode', role: 'owner', via: 'passcode'};
  if (!await adminConsoleEnsure(env)) return {deny: 'Admin accounts need the D1 database.'};
  const row = await env.DB.prepare(`SELECT email,name,role,active FROM admin_users WHERE email=?`).bind(adminEmail(p.sub)).first().catch(() => null);
  if (!row || !row.active) return {deny: 'This admin account has been deactivated or removed.'};
  return {email: row.email, name: row.name || row.email, role: row.role, via: 'account'};
}

// Runs before every /admin/* route except /admin/login. With no valid session it lets the route
// answer 401 itself, exactly as before; otherwise it refuses what the role may not do.
export async function adminConsoleGuard(request, env, url, deps) {
  const who = await adminWho(request, env, deps);
  if (!who) return null;
  const json = deps.json;
  if (who.deny) return {deny: json({error: who.deny}, 401)};
  let bodyText = '';
  if (!['GET', 'HEAD'].includes(request.method)) bodyText = (await request.clone().text().catch(() => '')).slice(0, 20000);
  // Refused calls are still written to the activity log (with status 403) by worker.js.
  const ok = adminRoleAllows(who.role, request.method, url.pathname);
  if (ok !== true) return {who, bodyText, deny: json({error: ok, role: who.role}, 403)};
  return {who, bodyText};
}

// ── Activity log ───────────────────────────────────────────────────────────────────────────────
const SUMMARY = {
  '/admin/clients/delete': 'Deleted the client',
  '/admin/clients/impersonate': 'Opened the dashboard as the client',
  '/admin/clients/health-run': 'Ran health checks',
  '/admin/clients/notes': 'Changed notes or tags',
  '/admin/whatsapp/recover': 'Recovered a WhatsApp number',
  '/admin/whatsapp/fix-delivery': 'Fixed incoming WhatsApp messages',
  '/admin/backfill-engine-webhooks': 'Synced engine webhooks for every client',
  '/admin/billing-refresh': 'Refreshed billing from the gateway',
  '/admin/billing-portal-link': 'Opened the billing portal for the client',
  '/admin/billing-reset-anchor': 'Reset the billing cycle',
  '/admin/ceo-bot': 'Changed the CEO Bot switch',
  '/admin/accounting-module': 'Changed the Accounting switch',
  '/admin/custom-dashboard': 'Changed the custom dashboard',
  '/admin/ops-alerts': 'Changed platform alerts',
  '/admin/leads-d1-action': 'Fast Leads action',
};
const SECRET_KEYS = /pass|secret|token|key|otp|code/i;
const parse = t => { try { return JSON.parse(t); } catch (e) { return null; } };
export function adminActivityClientId(path, body, url) {
  const b = Array.isArray(body) ? body[0] : body;
  const v = b?.client_id ?? b?.ClientId ?? url?.searchParams?.get('client_id');
  if (v != null && Number(v)) return Number(v);
  if (/\/api\/v2\/tables\/mxl33bg4wi70fqj\/records/.test(path) && b?.Id) return Number(b.Id);
  return null;
}
export function adminActivitySummary(method, path, body) {
  const b = Array.isArray(body) ? body[0] : (body || {});
  if (path === '/admin/login') return 'Signed in';
  if (SUMMARY[path]) {
    let s = SUMMARY[path];
    if (path === '/admin/ceo-bot' || path === '/admin/accounting-module') s += b.enabled != null ? ` → ${b.enabled === true || b.enabled === 'Yes' ? 'on' : 'off'}` : '';
    if (path === '/admin/custom-dashboard') s += ` → ${b.custom_dashboard || 'standard'}`;
    if (path === '/admin/clients/notes' && b.add_tag) s = `Added tag “${b.add_tag}”`;
    if (path === '/admin/clients/notes' && b.remove_tag) s = `Removed tag “${b.remove_tag}”`;
    if (path === '/admin/ops-alerts' && b.action) s += ` (${b.action})`;
    if (Array.isArray(b.client_ids)) s += ` for ${b.client_ids.length} clients`;
    return s;
  }
  if (path === '/admin/ai-reply') return `AI Reply: ${b.action || 'change'}${b.days ? ` +${b.days} days` : ''}${b.reason ? ` — ${String(b.reason).slice(0, 80)}` : ''}`;
  if (path.startsWith('/admin/clients/users/')) {
    const a = path.slice('/admin/clients/users/'.length);
    return `Users: ${a.replace(/-/g, ' ')}${b.email ? ' ' + b.email : ''}`;
  }
  if (path.startsWith('/admin/team')) return `Admin accounts: ${b.action || 'change'}${b.email ? ' ' + b.email : ''}${b.role ? ` (${b.role})` : ''}`;
  if (path.startsWith('/admin/me/')) return 'Changed own password';
  if (path === '/admin/backups/restore') return `Backups: ${b.apply ? 'restored missing leads' : 'checked what a restore would bring back'} for client #${b.client || '?'} from backup run ${b.run || '?'}`;
  if (path === '/admin/backups') return `Backups: ${b.action === 'run' ? 'back up now' : b.action === 'verify' ? 'checked a backup' : b.action === 'settings' ? `settings (auto ${b.auto ? 'on' : 'off'}, ${b.time || ''})` : b.action || 'change'}`;
  if (path.startsWith('/admin/nocodb/')) {
    const fields = Object.keys(b || {}).filter(k => k !== 'Id' && !SECRET_KEYS.test(k));
    const isClients = path.includes('mxl33bg4wi70fqj');
    if (isClients && method === 'PATCH' && fields.length === 1 && fields[0] === 'active') return b.active === 'Yes' ? 'Activated the client' : 'Suspended the client';
    return `${method === 'DELETE' ? 'Deleted a record' : isClients ? 'Edited the client' : 'Edited a record'}${fields.length ? ': ' + fields.slice(0, 8).join(', ') + (fields.length > 8 ? '…' : '') : ''}`;
  }
  if (path.startsWith('/admin/billing/') || path.startsWith('/admin/razorpay/')) {
    const tail = path.replace(/^\/admin\/(billing|razorpay)\//, '').replace(/[/-]/g, ' ');
    return `Billing: ${tail}${b.action ? ' — ' + b.action : ''}${b.plan_tier ? ' (' + b.plan_tier + ')' : ''}${b.plan_status ? ' ' + b.plan_status : ''}`;
  }
  return `${method} ${path}`;
}
export async function adminActivityRecord(env, {who, method, path, url, bodyText, status, ip, summary}) {
  try {
    if (!await adminConsoleEnsure(env)) return;
    const body = parse(bodyText || '') || {};
    await env.DB.prepare(`INSERT INTO admin_activity (at,actor,actor_name,role,method,path,client_id,status,summary,ip) VALUES (?,?,?,?,?,?,?,?,?,?)`)
      .bind(new Date().toISOString(), who?.email || null, who?.name || null, who?.role || null, method, path.slice(0, 200),
        adminActivityClientId(path, body, url), Number(status) || null, String(summary || adminActivitySummary(method, path, body)).slice(0, 300), ip || null).run();
  } catch (e) { console.error('[admin-console] activity', e?.message || e); }
}
// Which calls get written to the log.
export function adminShouldLog(method, path) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(method)) return false;
  if (READ_LIKE.has(path) || path === '/admin/login') return false;
  return path.startsWith('/admin/');
}

// ── Reports ────────────────────────────────────────────────────────────────────────────────────
// billing_events.event_type → what it means for the business, or null.
export function adminBillingMovement(type, status) {
  const t = String(type || '').toLowerCase();
  if (/^(customer\.subscription\.created|subscription\.activated|subscription\.linked|checkout\.session\.completed)$/.test(t)) return 'new';
  if (/^(customer\.subscription\.deleted|subscription\.cancelled|subscription\.canceled|subscription\.completed|subscription\.halted)$/.test(t)) return 'churn';
  if (/(payment_failed|payment\.failed|invoice\.payment_action_required)/.test(t)) return 'failed_payment';
  if (/^(invoice\.paid|invoice\.payment_succeeded|subscription\.charged|payment\.captured)$/.test(t)) return 'payment';
  if (t === 'cancel.feedback') return 'cancel_reason';
  if (t === 'plan.manual_set') return 'manual';
  return null;
}
export function adminGrowthFromEvents(rows, months = 12, now = new Date()) {
  const keys = [];
  for (let i = months - 1; i >= 0; i--) keys.push(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1)).toISOString().slice(0, 7));
  const out = Object.fromEntries(keys.map(k => [k, {month: k, new: 0, churn: 0, failed_payment: 0, payments: 0, revenue: {}, cancel_reasons: []}]));
  const seen = new Set();
  for (const r of rows || []) {
    const m = String(r.created_at || '').slice(0, 7), o = out[m];
    if (!o) continue;
    const kind = adminBillingMovement(r.event_type, r.status);
    if (!kind) continue;
    // A subscription created and then activated is one new customer, not two.
    const dedupe = kind === 'new' || kind === 'churn' ? `${kind}|${r.client_id || r.object_id}|${m}` : null;
    if (dedupe) { if (seen.has(dedupe)) continue; seen.add(dedupe); }
    if (kind === 'payment') {
      o.payments++;
      if (r.amount != null && r.currency) o.revenue[r.currency] = (o.revenue[r.currency] || 0) + Number(r.amount);
    } else if (kind === 'cancel_reason') { if (r.note && o.cancel_reasons.length < 20) o.cancel_reasons.push({client_id: r.client_id, note: r.note}); }
    else if (kind !== 'manual') o[kind]++;
  }
  return keys.map(k => out[k]);
}

async function reportUsage(env, deps, days) {
  const since = new Date(Date.now() - (days - 1) * 86400000).toISOString().slice(0, 10);
  const q = async (sql, ...args) => { try { return (await env.DB.prepare(sql).bind(...args).all()).results || []; } catch (e) { return []; } };
  const [ai, bot, tpl] = await Promise.all([
    q(`SELECT client_id, model, SUM(calls) AS calls, SUM(in_tokens) AS in_t, SUM(out_tokens) AS out_t FROM ai_usage_daily WHERE day>=? GROUP BY client_id, model`, since),
    q(`SELECT client_id, COUNT(*) AS n, SUM(CASE WHEN ok=0 THEN 1 ELSE 0 END) AS failed FROM bot_reply_log WHERE created_at>=? GROUP BY client_id`, since + 'T00:00:00.000Z'),
    q(`SELECT client_id, COUNT(*) AS n FROM wa_template_sends WHERE created_at>=? GROUP BY client_id`, since + 'T00:00:00.000Z'),
  ]);
  const clients = {};
  const row = id => (clients[id] = clients[id] || {ai_calls: 0, ai_tokens: 0, ai_cost_usd: 0, unpriced_calls: 0, bot_replies: 0, bot_failed: 0, template_sends: 0, models: {}});
  for (const r of ai) {
    const o = row(r.client_id), inT = Number(r.in_t) || 0, outT = Number(r.out_t) || 0, calls = Number(r.calls) || 0;
    const cost = deps.bhCost ? deps.bhCost(r.model, inT, outT) : null;
    o.ai_calls += calls; o.ai_tokens += inT + outT;
    if (cost == null) o.unpriced_calls += calls; else o.ai_cost_usd += cost;
    o.models[r.model] = (o.models[r.model] || 0) + inT + outT;
  }
  for (const r of bot) { const o = row(r.client_id); o.bot_replies = Number(r.n) || 0; o.bot_failed = Number(r.failed) || 0; }
  for (const r of tpl) row(r.client_id).template_sends = Number(r.n) || 0;
  const totals = {ai_calls: 0, ai_tokens: 0, ai_cost_usd: 0, bot_replies: 0, template_sends: 0};
  for (const o of Object.values(clients)) {
    o.ai_cost_usd = Math.round(o.ai_cost_usd * 100) / 100;
    for (const k of Object.keys(totals)) totals[k] += o[k];
  }
  totals.ai_cost_usd = Math.round(totals.ai_cost_usd * 100) / 100;
  return {days, since, clients, totals, note: 'AI cost is estimated from the tokens each provider reported, at list prices in USD. Bot replies are kept 30 days.'};
}

// ── Routes ─────────────────────────────────────────────────────────────────────────────────────
export function adminConsoleOwnsPath(p) {
  return p === '/admin/login' || p === '/admin/me' || p.startsWith('/admin/me/') || p === '/admin/team' || p === '/admin/activity' || p.startsWith('/admin/reports/');
}
const userOut = r => ({email: r.email, name: r.name || '', role: r.role, active: !!r.active, created_at: r.created_at || null, created_by: r.created_by || null, last_login_at: r.last_login_at || null, password_changed_at: r.password_changed_at || null});

export async function adminConsoleHandleRoute(request, env, deps, url, guard) {
  const {json} = deps;
  const p = url.pathname, m = request.method;
  const ip = request.headers.get('CF-Connecting-IP') || '';

  if (p === '/admin/login') {
    if (m !== 'POST') return json({error: 'Use POST'}, 405);
    const body = await request.json().catch(() => ({}));
    const email = adminEmail(body.email);
    const secret = String(body.password ?? body.passcode ?? '');
    if (!secret) return json({error: 'Enter your password.'}, 400);
    if (!email) {
      if (!env.ADMIN_PASSCODE) return json({error: 'Admin login is not configured on the server.'}, 500);
      if (!adminSafeEqual(secret, env.ADMIN_PASSCODE)) {
        await adminActivityRecord(env, {who: {email: 'passcode', name: 'Master passcode'}, method: m, path: p, status: 401, ip, summary: 'Failed sign-in (master passcode)'});
        return json({error: 'Wrong passcode.'}, 401);
      }
      const who = {email: 'passcode', name: 'Master passcode', role: 'owner', via: 'passcode'};
      await adminActivityRecord(env, {who, method: m, path: p, status: 200, ip, summary: 'Signed in with the master passcode'});
      return json({session_token: await adminSignSession(env, deps, who), admin: who});
    }
    if (!await adminConsoleEnsure(env)) return json({error: 'Admin accounts need the D1 database.'}, 500);
    const row = await env.DB.prepare(`SELECT * FROM admin_users WHERE email=?`).bind(email).first().catch(() => null);
    const good = row && row.active ? await adminVerifyPassword(secret, row.pass_hash) : (await adminHashPassword(secret), false); // same work either way
    if (!good) {
      await adminActivityRecord(env, {who: {email, name: row?.name || email, role: row?.role || null}, method: m, path: p, status: 401, ip, summary: row && !row.active ? 'Failed sign-in (account deactivated)' : 'Failed sign-in'});
      return json({error: 'Wrong email or password.'}, 401);
    }
    const now = new Date().toISOString();
    await env.DB.prepare(`UPDATE admin_users SET last_login_at=? WHERE email=?`).bind(now, email).run().catch(() => {});
    const who = {email, name: row.name || email, role: row.role, via: 'account'};
    await adminActivityRecord(env, {who, method: m, path: p, status: 200, ip, summary: 'Signed in'});
    return json({session_token: await adminSignSession(env, deps, who), admin: who});
  }

  const who = guard?.who || await adminWho(request, env, deps);
  if (!who || who.deny) return json({error: who?.deny || 'Invalid or expired admin session'}, 401);

  if (p === '/admin/me' && m === 'GET') {
    let accounts = 0;
    if (await adminConsoleEnsure(env)) accounts = Number((await env.DB.prepare(`SELECT COUNT(*) AS n FROM admin_users WHERE active=1`).first().catch(() => null))?.n) || 0;
    return json({admin: who, roles: ADMIN_ROLES, active_accounts: accounts});
  }

  if (p === '/admin/me/password' && m === 'POST') {
    if (who.via !== 'account') return json({error: 'The master passcode is a Worker secret: change it with wrangler secret put ADMIN_PASSCODE.'}, 409);
    const {current, next} = await request.json().catch(() => ({}));
    const row = await env.DB.prepare(`SELECT pass_hash FROM admin_users WHERE email=?`).bind(who.email).first();
    if (!row || !await adminVerifyPassword(String(current || ''), row.pass_hash)) return json({error: 'Your current password is wrong.'}, 400);
    const bad = adminPasswordProblem(next);
    if (bad) return json({error: bad}, 400);
    await env.DB.prepare(`UPDATE admin_users SET pass_hash=?, password_changed_at=? WHERE email=?`).bind(await adminHashPassword(next), new Date().toISOString(), who.email).run();
    return json({ok: true});
  }

  if (p === '/admin/team') {
    if (who.role !== 'owner') return json({error: 'Only an owner can manage admin accounts.'}, 403);
    if (!await adminConsoleEnsure(env)) return json({error: 'Admin accounts need the D1 database.'}, 500);
    if (m === 'GET') {
      const {results} = await env.DB.prepare(`SELECT * FROM admin_users ORDER BY active DESC, role, email`).all();
      return json({admins: (results || []).map(userOut), roles: ADMIN_ROLES, me: who});
    }
    if (m !== 'POST') return json({error: 'Use GET or POST'}, 405);
    const body = await request.json().catch(() => ({}));
    const email = adminEmail(body.email);
    const now = new Date().toISOString();
    const get = () => env.DB.prepare(`SELECT * FROM admin_users WHERE email=?`).bind(email).first();
    const owners = async () => Number((await env.DB.prepare(`SELECT COUNT(*) AS n FROM admin_users WHERE role='owner' AND active=1`).first())?.n) || 0;
    if (!isEmail(email)) return json({error: 'Enter a valid email.'}, 400);
    if (body.action === 'create') {
      const role = ADMIN_ROLES[body.role] ? body.role : null;
      if (!role) return json({error: 'Choose a role.'}, 400);
      if (await get()) return json({error: 'There is already an admin account for that email.'}, 409);
      const password = body.password ? String(body.password) : adminGeneratePassword();
      const bad = adminPasswordProblem(password);
      if (bad) return json({error: bad}, 400);
      await env.DB.prepare(`INSERT INTO admin_users (email,name,role,pass_hash,active,created_at,created_by,password_changed_at) VALUES (?,?,?,?,1,?,?,?)`)
        .bind(email, String(body.name || '').trim().slice(0, 80) || email.split('@')[0], role, await adminHashPassword(password), now, who.email, now).run();
      return json({ok: true, admin: userOut(await get()), password: body.password ? undefined : password});
    }
    const row = await get();
    if (!row) return json({error: 'No admin account for that email.'}, 404);
    const self = who.via === 'account' && email === who.email;
    if (body.action === 'update') {
      const role = body.role != null ? (ADMIN_ROLES[body.role] ? body.role : null) : row.role;
      if (!role) return json({error: 'Unknown role.'}, 400);
      const active = body.active != null ? (body.active ? 1 : 0) : row.active;
      if (self && (role !== row.role || !active)) return json({error: 'You cannot change your own role or deactivate yourself. Ask another owner.'}, 409);
      const name = body.name != null ? String(body.name).trim().slice(0, 80) : row.name;
      await env.DB.prepare(`UPDATE admin_users SET name=?, role=?, active=? WHERE email=?`).bind(name, role, active, email).run();
      return json({ok: true, admin: userOut(await get())});
    }
    if (body.action === 'reset-password') {
      const password = body.password ? String(body.password) : adminGeneratePassword();
      const bad = adminPasswordProblem(password);
      if (bad) return json({error: bad}, 400);
      await env.DB.prepare(`UPDATE admin_users SET pass_hash=?, password_changed_at=? WHERE email=?`).bind(await adminHashPassword(password), now, email).run();
      return json({ok: true, email, password: body.password ? undefined : password});
    }
    if (body.action === 'delete') {
      if (self) return json({error: 'You cannot remove your own account.'}, 409);
      if (row.role === 'owner' && row.active && await owners() <= 1 && who.via === 'account') return json({error: 'This is the last owner account.'}, 409);
      await env.DB.prepare(`DELETE FROM admin_users WHERE email=?`).bind(email).run();
      return json({ok: true, email});
    }
    return json({error: 'Unknown action'}, 400);
  }

  if (p === '/admin/activity' && m === 'GET') {
    if (!await adminConsoleEnsure(env)) return json({items: []});
    const s = url.searchParams, where = [], args = [];
    if (s.get('actor')) { where.push('actor=?'); args.push(adminEmail(s.get('actor'))); }
    if (Number(s.get('client_id'))) { where.push('client_id=?'); args.push(Number(s.get('client_id'))); }
    if (Number(s.get('before'))) { where.push('id<?'); args.push(Number(s.get('before'))); }
    if (s.get('q')) { where.push('(summary LIKE ? OR path LIKE ? OR actor_name LIKE ?)'); const like = `%${s.get('q').slice(0, 60)}%`; args.push(like, like, like); }
    if (s.get('failed') === '1') where.push('status>=400');
    const limit = Math.min(Math.max(Number(s.get('limit')) || 100, 1), 500);
    const {results} = await env.DB.prepare(`SELECT * FROM admin_activity ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT ${limit}`).bind(...args).all();
    const {results: actors} = await env.DB.prepare(`SELECT actor, MAX(actor_name) AS name, COUNT(*) AS n FROM admin_activity WHERE actor IS NOT NULL GROUP BY actor ORDER BY n DESC LIMIT 50`).all();
    return json({items: results || [], actors: actors || [], more: (results || []).length === limit});
  }

  if (p === '/admin/reports/usage' && m === 'GET') {
    const days = Math.min(Math.max(Number(url.searchParams.get('days')) || 30, 1), 90);
    return json(await reportUsage(env, deps, days));
  }
  if (p === '/admin/reports/growth' && m === 'GET') {
    const months = Math.min(Math.max(Number(url.searchParams.get('months')) || 12, 1), 24);
    const now = new Date();
    const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - months + 1, 1)).toISOString();
    let rows = [];
    try { rows = (await env.DB.prepare(`SELECT event_type, client_id, object_id, amount, currency, status, note, created_at FROM billing_events WHERE created_at>=? ORDER BY created_at`).bind(from).all()).results || []; } catch (e) {}
    return json({months: adminGrowthFromEvents(rows, months, now)});
  }
  return json({error: 'Not found'}, 404);
}
