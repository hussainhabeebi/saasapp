// The real Worker over an in-memory database, for cleaning.spec.js: the page and the server are
// tested together, with nothing mocked between them. Everything outside (NocoDB, WhatsApp) is stubbed.
// Prints its port when ready. POST /__sign {email} gives a dashboard session.
import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import worker from '../../cloudflare-worker/worker.js';

const db = new DatabaseSync(':memory:');
const prepare = sql => { let args = []; const st = {
  bind(...a) { args = a.map(v => v === undefined ? null : v); return st; },
  async run() { const r = db.prepare(sql).run(...args); return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }; },
  async all() { return { results: db.prepare(sql).all(...args) }; }, async first() { return db.prepare(sql).get(...args) || null; } }; return st; };
const files = new Map(), port = Number(process.argv[2]) || 0;
const env = { SESSION_SIGNING_KEY: 's', NOCODB_BASE: 'https://nc.test', NOCODB_TOKEN: 't', DB: { prepare, async batch(l) { db.exec('SAVEPOINT b'); try { const o = []; for (const s of l) o.push(await s.run()); db.exec('RELEASE b'); return o; } catch (e) { db.exec('ROLLBACK TO b'); throw e; } } },
  HOSPITALITY_MEDIA: { async put(k, v, o) { files.set(k, { body: v, httpMetadata: o.httpMetadata }); }, async get(k) { return files.get(k) || null; } } };
const client = { Id: 7, client_name: 'Sparkle Cleaning', industry: 'cleaning', cleaning_enabled: 'Yes', authentik_email: 'owner@clean.example', team_emails: 'sup@clean.example, acc@clean.example', team_permissions: '{}', deal_currency: 'AED', bot_config: '{"timezone":"Asia/Dubai"}', custom_dashboard: 'cleaning' };
globalThis.fetch = async (url, o = {}) => /\/records\/7\b/.test(String(url)) ? Response.json(client) : o.method && o.method !== 'GET' ? Response.json({}) : Response.json({ list: /mxl33bg4wi70fqj/.test(String(url)) ? [client] : [] });
async function sign(email) {
  const body = btoa(JSON.stringify({ cid: 7, email, exp: Math.floor(Date.now() / 1000) + 3600 })), key = await crypto.subtle.importKey('raw', new TextEncoder().encode('s'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return body + '.' + Buffer.from(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body))).toString('base64url');
}
const server = http.createServer(async (req, res) => {
  const chunks = []; for await (const c of req) chunks.push(c); const body = Buffer.concat(chunks);
  let r;
  if (req.url === '/__sign') r = Response.json({ token: await sign(JSON.parse(body).email) });
  else if (req.url === '/session/me') { const p = JSON.parse(atob((req.headers.authorization || '').slice(7).split('.')[0] || 'e30=')); r = Response.json({ client_id: '7', email: p.email, client }); }
  else r = await worker.fetch(new Request(`http://127.0.0.1:${server.address().port}${req.url}`, { method: req.method, headers: Object.fromEntries(Object.entries(req.headers).filter(([k]) => !['host', 'connection', 'content-length'].includes(k))), ...(body.length ? { body } : {}), redirect: 'manual' }), env, { waitUntil: p => p.catch(() => {}) });
  res.writeHead(r.status, { ...Object.fromEntries(r.headers), 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }); res.end(Buffer.from(await r.arrayBuffer()));
});
server.listen(port, '127.0.0.1', () => { env.WORKER_BASE_URL = `http://127.0.0.1:${server.address().port}`; console.log('PORT ' + server.address().port); });
