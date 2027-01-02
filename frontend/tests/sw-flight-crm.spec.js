// sw.js and the Flight CRM: flight-crm.html, the module pages it opens in frames (fcframe=1) and
// their scripts are kept on the device, so the CRM opens even with the server unreachable; the same
// module pages opened on their own still load from the network. Runs the real sw.js over local HTTP.
import { test, expect } from '@playwright/test';
import http from 'node:http';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SW = readFileSync(path.resolve(__dirname, '../sw.js'), 'utf8');

test('the Flight CRM and its module frames open from the device when the server is down', async ({ page }) => {
  let down = false; const hits = [];
  const server = http.createServer((req, res) => {
    const p = new URL(req.url, 'http://x').pathname; hits.push(p);
    if (down) { req.socket.destroy(); return; }
    const send = (type, body) => { res.writeHead(200, { 'Content-Type': type }); res.end(body); };
    if (p === '/sw.js') return send('text/javascript', SW);
    if (p === '/crm.js') return send('text/javascript', `window.CRM_OK=1;`);
    if (p === '/ta.js') return send('text/javascript', `window.TA_OK=1;`);
    if (p === '/flight-crm.html') return send('text/html', `<!doctype html><script src="crm.js"></script><iframe id="f" src="travel-agency.html?embed=1&fcframe=1"></iframe><script>navigator.serviceWorker.register('/sw.js');</script>`);
    if (p === '/travel-agency.html') return send('text/html', `<!doctype html><script src="ta.js"></script><p>TA</p>`);
    if (p === '/proposals.html') return send('text/html', `<!doctype html><p>P</p>`);
    if (p === '/offline.html') return send('text/html', `<!doctype html><p>OFFLINE</p>`);
    res.writeHead(404); res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => route.abort());
    await page.goto(base + '/flight-crm.html');
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload();                                   // controlled now: page, frame and scripts get kept
    expect(await page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
    // The CRM asks for the module pages it can open; they are kept too.
    await page.evaluate(() => navigator.serviceWorker.controller.postMessage({ type: 'lv-cache-pages', pages: ['/proposals.html', '/not-a-module.html'] }));
    await expect.poll(() => page.evaluate(async () => !!(await (await caches.open('lv-shell-v2')).match(location.origin + '/proposals.html')))).toBe(true);
    expect(await page.evaluate(async () => !!(await (await caches.open('lv-shell-v2')).match(location.origin + '/not-a-module.html')))).toBe(false);
    await page.waitForTimeout(300);

    down = true;
    await page.reload();
    expect(await page.evaluate(() => window.CRM_OK)).toBe(1);
    const frame = page.frames().find(f => /travel-agency/.test(f.url()));
    await expect(frame.locator('p')).toHaveText('TA');
    expect(await frame.evaluate(() => window.TA_OK)).toBe(1);

    // Opened on its own (no fcframe), the module page is not served from the CRM's copy.
    down = false; hits.length = 0;
    await page.goto(base + '/travel-agency.html');
    expect(hits).toContain('/travel-agency.html');
  } finally { server.close(); }
});

test('module data inside the CRM opens from the device, updates in the background, and a save is never shown stale', async ({ page }) => {
  let version = 'v1'; const apiHits = [];
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x'), p = u.pathname;
    const send = (type, body) => { res.writeHead(200, { 'Content-Type': type }); res.end(body); };
    if (p === '/sw.js') return send('text/javascript', SW.split("'https://leadvyne-api-proxy.leadvyne.workers.dev'").join(`'http://${req.headers.host}'`));
    if (p === '/api/trips') { apiHits.push(req.method); return send('application/json', JSON.stringify({ v: version })); }
    if (p === '/flight-crm.html') return send('text/html', `<!doctype html><iframe id="f" src="travel-agency.html?embed=1&fcframe=1"></iframe><script>navigator.serviceWorker.register('/sw.js');</script>`);
    if (p === '/travel-agency.html') return send('text/html', `<!doctype html><p id="d">…</p><script>
      window.changed = 0;
      navigator.serviceWorker.addEventListener('message', e => { if (e.data.type === 'lv-data-changed') window.changed++; });
      window.load = () => fetch('/api/trips', { headers: { Authorization: 'Bearer t' } }).then(r => r.json()).then(d => { document.getElementById('d').textContent = d.v; return d.v; });
      window.save = () => fetch('/api/trips', { method: 'POST', headers: { Authorization: 'Bearer t' }, body: '{}' });
      load();</script>`);
    res.writeHead(404); res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => route.abort());
    await page.goto(base + '/flight-crm.html');
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload();                                   // controlled: the first read is kept
    const frame = () => page.frames().find(f => /travel-agency/.test(f.url()));
    await expect(frame().locator('#d')).toHaveText('v1');

    version = 'v2';                                        // changed on the server
    await page.reload();
    await expect(frame().locator('#d')).toHaveText('v1');  // from the device at once…
    await expect.poll(() => frame().evaluate(() => window.changed)).toBe(1);   // …and told it changed
    expect(await frame().evaluate(() => load())).toBe('v2');                   // the refreshed copy is kept

    version = 'v3';
    await frame().evaluate(() => save());                  // a save drops the kept reads
    expect(await frame().evaluate(() => load())).toBe('v3');                   // read straight from the server
    expect(apiHits.filter(m => m === 'POST')).toHaveLength(1);
  } finally { server.close(); }
});
