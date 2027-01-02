/* ── Leadvyne service worker ──
   The light app (m.html), Chats (chats.html) and the desktop dashboard work offline and update in
   the background; every other page behaves as before (network first, cache as the offline fallback).

   Light app, Chats and the desktop dashboard (the dashboard and the store screens, ecom.html, once a PC has opened them):
   • App files — cached on install and served from the cache at once (stale-while-revalidate): the
     app opens instantly even with no connection, and the new version downloads in the background.
     When a page changed, open pages get {type:'lv-update'} and show "New version — tap to refresh".
   • Data — the Worker's GET answers (leads, chats, counts, session…) are kept per signed-in user
     (key = URL + a hash of the session) and served when the network is down or slow (6 s), marked
     x-lv-offline: 1. Searches and live deltas are not kept. Cleared on sign-out ({type:'lv-signout'}).
   • Edits made offline — the page queues them in lv-outbox.js; Background Sync ('lv-outbox') sends
     them when the phone is online again, even with the app closed (Android).
   • Background refresh — Periodic Background Sync ('lv-refresh', installed app on Android) refreshes
     the app files and the data kept for the signed-in user, so the next open — online or not — is
     recent. Browsers decide how often (typically every few hours); iPhone has neither sync. */
// The offline outbox. If it can't load, everything else (pages, caches, push alerts) still works.
try { importScripts('lv-outbox.js'); } catch (e) { console.error('[sw] lv-outbox.js not loaded', e); }
if (!self.LVOutbox) {
  const none = () => Promise.resolve(null);
  self.LVOutbox = { kvGet: none, kvSet: none, kvDel: none, clear: none, count: () => Promise.resolve(0), flush: () => Promise.resolve({ sent: 0, left: 0, failed: [] }) };
}

const CACHE = 'lv-v20';                  // pages/files of the rest of the site (as before)
const SHELL = 'lv-shell-v2';             // light app + Chats files
const DATA = 'lv-data-v1';               // the Worker's answers, per user
const KEEP = [CACHE, SHELL, DATA];
const OFFLINE_URL = '/offline.html';
const API_ORIGIN = 'https://leadvyne-api-proxy.leadvyne.workers.dev';
// Kept on the device and served from it first. m.html and Chats are fetched on install; the
// desktop dashboard (about 2 MB) only once a PC has opened it — phones never download it.
// ecom.html (the store screens inside the desktop store workspace) joins once a PC has opened it, like
// the dashboard — so Orders/Products open from this device at once and update in the background.
const SHELL_PAGES = ['/m.html', '/chats.html', '/dashboard.html', '/ecom.html', '/flight-crm.html', '/scallops.html', '/kmc.html', '/hospitality-skin.html', '/travel-skin.html', '/ecom-crm.html', '/fmcg.html', '/cleaning.html', '/fazil-desk.html'];
// The skins that open Leadvyne pages inside themselves as frames (Flight CRM, Scallops, KMC).
const CRM_SHELLS = ['/flight-crm.html', '/scallops.html', '/kmc.html', '/hospitality-skin.html', '/travel-skin.html', '/ecom-crm.html', '/fmcg.html', '/cleaning.html', '/fazil-desk.html'];
const SHELL_PRECACHE = ['/m.html', '/chats.html'];
// The Leadvyne pages the Flight CRM (flight-crm.html) opens inside itself. Served from the device
// like the shell pages, but only inside the CRM: its frames carry fcframe=1 in their address (as do
// the scripts and Worker reads those frames make, through their client's URL). Opened anywhere else
// they load from the network as before. Cached when first opened, or when the CRM asks (lv-cache-pages).
const FRAME_PAGES = ['/travel-agency.html', '/live-travel-agency.html', '/profiles.html', '/umrah-ops.html', '/travel-accounts.html',
  '/accounting.html', '/broadcast.html', '/proposals.html', '/meetings-calendar.html'];
const isCrmFrame = u => { try { const x = new URL(u); return FRAME_PAGES.includes(x.pathname) && x.searchParams.get('fcframe') === '1'; } catch (e) { return false; } };
// Loaded by these pages from script (not in their HTML), so not found by scanning it.
const SHELL_EXTRA = ['/offline.html', '/manifest.json', '/lv-outbox.js', '/icons/icon-192.png', '/icons/icon-512.png', '/icons/apple-touch-icon.png',
  '/call-score.js?v=9', '/staff-performance.js?v=1', '/home-insights.js?v=1', '/followup-v3-bulk.js?v=1', '/vendor/jspdf/jspdf.umd.min.js', '/vendor/lamejs/lame.min.js'];
const DATA_MAX = 400, API_WAIT_MS = 6000, WARM_MAX = 30, DATA_ITEM_MAX = 3e6;
const abs = p => new URL(p, self.registration.scope).href;
// app.leadvyne.com/ serves the dashboard (nginx try_files) — the same page as /dashboard.html.
const shellPathOf = p => (p === '/' && /^app\./.test(self.location.hostname) ? '/dashboard.html' : p);
const isShellPath = p => SHELL_PAGES.includes(shellPathOf(p));

// Local scripts/styles a page's HTML refers to (src=/href=), as absolute URLs.
function assetsOf(html, base) {
  const out = new Set();
  const re = /(?:src|href)="([^"#]+\.(?:js|css)(?:\?[^"]*)?)"/g;
  let m;
  while ((m = re.exec(html))) {
    if (/^(https?:)?\/\//.test(m[1]) || m[1].includes('${')) continue;
    try { out.add(new URL(m[1], base).href); } catch (e) {}
  }
  return [...out];
}
// What a page is, for "did it change": Cloudflare adds its own bits to every HTML answer (a bot-check
// script carrying the request id and time, the analytics beacon, scrambled e-mail links), so two
// downloads of the very same deploy never match byte for byte. Left in, every visit looked like a new
// version: the dashboard's "Refresh" banner came back after each refresh and Chats kept reloading.
const pageSig = html => String(html)
  .replace(/<script\b[^>]*>(?:(?!<\/script>)[\s\S])*?(?:__CF\$cv\$params|\/cdn-cgi\/|cloudflareinsights)(?:(?!<\/script>)[\s\S])*<\/script>/g, '')
  .replace(/<script\b[^>]*\b(?:src="[^"]*(?:\/cdn-cgi\/|cloudflareinsights)[^"]*"|data-cf-beacon=(?:'[^']*'|"[^"]*"))[^>]*>\s*<\/script>/g, '')
  .replace(/\/cdn-cgi\/l\/email-protection#[0-9a-f]+/gi, '')
  .replace(/\sdata-cfemail="[0-9a-f]*"/gi, '')
  .replace(/<span class="__cf_email__"[^>]*>\[email&#160;protected\]<\/span>/g, '')
  .trim();
async function notify(msg) {
  const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  wins.forEach(w => { try { w.postMessage(msg); } catch (e) {} });
}
// "New version" goes only to the windows showing the page that changed (path = its shell path), so
// a Chats or store-screen deploy no longer pops the dashboard's banner, and the reverse.
// newClientId: the page being opened right now (a navigation's resultingClientId). It isn't in
// matchAll until it has loaded — before, the message went to the page being replaced and was lost —
// so it is waited for (up to 10 s) and told directly.
async function notifyPageChanged(path, newClientId = '') {
  const msg = { type: 'lv-update', page: path };
  const told = new Set();
  const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  wins.forEach(w => {
    let p = '';
    try { p = shellPathOf(new URL(w.url).pathname); } catch (e) {}
    if (p === path || (CRM_SHELLS.includes(p) && FRAME_PAGES.includes(path))) { try { w.postMessage(msg); told.add(w.id); } catch (e) {} }
  });
  if (!newClientId || told.has(newClientId)) return;
  for (let i = 0; i < 40; i++) {
    const cl = await self.clients.get(newClientId).catch(() => null);
    if (cl) { try { cl.postMessage(msg); } catch (e) {} return; }
    await new Promise(r => setTimeout(r, 250));
  }
}
// Download one page and the scripts/styles it refers to into SHELL; true when it changed.
async function cachePage(c, p) {
  try {
    const res = await fetch(abs(p), { cache: 'no-cache' });
    if (!res.ok) return false;
    const html = await res.clone().text();
    const old = await c.match(abs(p));
    const changed = !!old && pageSig(await old.text()) !== pageSig(html);
    await c.put(abs(p), res);
    await Promise.all(assetsOf(html, abs(p)).map(u => c.match(u).then(hit => hit || fetch(u).then(r => r.ok && c.put(u, r))).catch(() => {})));
    return changed;
  } catch (e) { return false; }
}
// Fetch the shell pages and everything they load into SHELL. Says so when a page changed.
async function warmShell({ announce = false } = {}) {
  const c = await caches.open(SHELL);
  const changed = [];
  // Always m.html and Chats; the dashboard only if this device has it already (a PC that opened it).
  const pages = [];
  for (const p of [...SHELL_PAGES, ...FRAME_PAGES]) if (SHELL_PRECACHE.includes(p) || await c.match(abs(p))) pages.push(p);
  for (const p of pages) if (await cachePage(c, p)) changed.push(p);
  await Promise.all(SHELL_EXTRA.map(p => c.match(abs(p)).then(hit => hit || fetch(abs(p)).then(r => r.ok && c.put(abs(p), r))).catch(() => {})));
  if (announce) for (const p of changed) await notifyPageChanged(p);
  return changed.length > 0;
}

self.addEventListener('install', e => {
  e.waitUntil(Promise.all([
    caches.open(CACHE).then(c => c.addAll([OFFLINE_URL]).catch(() => {})),
    warmShell({ announce: true }).catch(() => {}),
  ]));
  self.skipWaiting();
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => !KEEP.includes(k)).map(k => caches.delete(k)))));
  self.clients.claim();
});

async function clientUrl(e) {
  try {
    const id = e.clientId || e.resultingClientId;
    const cl = id ? await self.clients.get(id) : null;
    return cl ? cl.url : '';
  } catch (err) { return ''; }
}
// From the device first: the shell pages, and the Flight CRM's own frames.
async function fromDevice(e) { const u = await clientUrl(e); if (!u) return false; if (isCrmFrame(u)) return true; try { return isShellPath(new URL(u).pathname); } catch (err) { return false; } }
async function authKey(auth) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(auth || '')));
  return [...new Uint8Array(d)].slice(0, 8).map(b => b.toString(16).padStart(2, '0')).join('');
}
async function dataKey(req) {
  const u = new URL(req.url);
  u.searchParams.set('__lvu', await authKey(req.headers.get('Authorization')));
  return u.href;
}
// Not kept: searches, live deltas, anything that isn't a plain read of what's on screen.
const keepable = u => !/[?&](q|updated_since|since)=/.test(u.search) && !/\/(search|ai|send|upload|media)\b/.test(u.pathname);
async function trimData(c) {
  const keys = await c.keys();
  for (let i = 0; i < keys.length - DATA_MAX; i++) await c.delete(keys[i]);
}
async function rememberWarm(url) {
  try {
    const list = (await LVOutbox.kvGet('warm')) || [];
    const next = [url, ...list.filter(x => x !== url)].slice(0, WARM_MAX);
    await LVOutbox.kvSet('warm', next);
  } catch (e) {}
}
function offlineCopy(res) {
  const h = new Headers(res.headers);
  h.set('x-lv-offline', '1');
  return res.blob().then(b => new Response(b, { status: res.status, statusText: res.statusText, headers: h }));
}
// Network first (≤ 6 s), the user's kept copy when offline or slow; the copy is refreshed either way.
async function apiRead(e, req) {
  const u = new URL(req.url);
  const keep = keepable(u) && req.headers.get('Authorization');
  const key = keep ? await dataKey(req) : null;
  const c = await caches.open(DATA);
  const net = fetch(req).then(async res => {
    if (keep && res.ok && /json/.test(res.headers.get('content-type') || '')) {
      // Size from the body itself (chunked answers have no Content-Length): big reads aren't kept.
      const body = await res.clone().blob().catch(() => null);
      if (body && body.size < DATA_ITEM_MAX) {
        await c.put(key, new Response(body, { status: res.status, headers: { 'Content-Type': res.headers.get('content-type') || 'application/json' } }));
        trimData(c).catch(() => {}); rememberWarm(u.href).catch(() => {});
      }
    }
    return res;
  });
  if (!keep) return net;
  const cached = await c.match(key);
  if (!cached) return net;
  e.waitUntil(net.catch(() => {}));
  const slow = new Promise(r => setTimeout(() => r(null), API_WAIT_MS));
  const first = await Promise.race([net.catch(() => null), slow]);
  return first || offlineCopy(cached);
}
// The Flight CRM's module frames (travel agency, live flights, travellers, Umrah ops, accounts…):
// a read the device already has answers at once from the kept copy; the live answer is fetched
// behind it, kept, and when it differs the frame and the CRM are told ({type:'lv-data-changed'}),
// so the CRM refreshes that module quietly. Reads that must be live (fares, searches, wallet,
// session…) and reads the device doesn't have yet go to the network first as before.
const LIVE_ONLY = /\/(session|search|offers?|revalidate|wallet|fares?|availability|pric(e|es|ing)|preview|status|file|hold|book)\b/;
let _purgedAt = 0;   // last save seen from this device: a background answer started before it is not kept
async function apiReadCacheFirst(e, req, frameUrl) {
  const u = new URL(req.url);
  if (!keepable(u) || LIVE_ONLY.test(u.pathname) || !req.headers.get('Authorization')) return apiRead(e, req);
  const key = await dataKey(req), c = await caches.open(DATA);
  const cached = await c.match(key);
  if (!cached) return apiRead(e, req);
  const started = Date.now(), oldText = cached.clone().text().catch(() => null);
  e.waitUntil(fetch(req).then(async res => {
    if (!res.ok || !/json/.test(res.headers.get('content-type') || '')) return;
    const body = await res.text();
    if (body.length >= DATA_ITEM_MAX || started < _purgedAt) return;
    await c.put(key, new Response(body, { headers: { 'Content-Type': res.headers.get('content-type') || 'application/json' } }));
    rememberWarm(u.href).catch(() => {});
    if ((await oldText) !== body) await tellDataChanged(frameUrl, u.pathname);
  }).catch(() => {}));
  const h = new Headers(cached.headers); h.set('x-lv-cached', '1');
  return new Response(await cached.blob(), { status: cached.status, headers: h });
}
async function tellDataChanged(frameUrl, path) {
  const msg = { type: 'lv-data-changed', frame: frameUrl, path };
  const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  wins.forEach(w => { try { if (w.url === frameUrl || CRM_SHELLS.includes(new URL(w.url).pathname)) w.postMessage(msg); } catch (e) {} });
}
// A save, from any page: this user's kept reads are dropped, so whatever is read next comes from
// the server and nothing shows the old copy after a change.
async function purgeUserData(req) {
  _purgedAt = Date.now();
  const auth = req.headers.get('Authorization'); if (!auth) return;
  const who = await authKey(auth), c = await caches.open(DATA);
  for (const k of await c.keys()) { try { if (new URL(k.url).searchParams.get('__lvu') === who) await c.delete(k); } catch (e) {} }
}

// Cache first, refreshed in the background (the light app's files).
async function shellRead(e, req, key) {
  const c = await caches.open(SHELL);
  const cached = await c.match(key || req, { ignoreSearch: !!key });
  // Read the kept page now: once it is handed to the browser its body is used and can't be cloned,
  // which used to throw here and stop the new version from ever being saved.
  const oldText = key && cached ? cached.clone().text().catch(() => null) : Promise.resolve(null);
  let saved = Promise.resolve();
  const net = fetch(req).then(res => {
    if (res.ok && res.type !== 'opaque') {
      if (key) saved = res.clone().text().then(async html => {
        const old = await oldText;
        // The body is already decoded: keep only the type (a copied Content-Encoding would corrupt it).
        await c.put(key, new Response(html, { headers: { 'Content-Type': res.headers.get('content-type') || 'text/html; charset=utf-8' } }));
        if (old !== null && pageSig(old) !== pageSig(html)) await notifyPageChanged(new URL(key).pathname, e.resultingClientId || '');
        assetsOf(html, key).forEach(u => c.match(u).then(hit => hit || fetch(u).then(r => r.ok && c.put(u, r))).catch(() => {}));
      }).catch(() => {});
      else c.put(req, res.clone()).catch(() => {});
    }
    return res;
  });
  // Keep the worker alive until the new copy is saved and the page has been told about it.
  if (cached) { e.waitUntil(net.then(() => saved).catch(() => {})); return cached; }
  return net.catch(() => (key ? caches.match(OFFLINE_URL) : Response.error()));
}

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') {
    // Not answered here (the browser sends it as usual); only the kept reads are dropped.
    // Saves from the Flight CRM and its module frames only (Chats' read receipts etc. don't count).
    if (req.method !== 'OPTIONS' && req.url.startsWith(API_ORIGIN) && !/\/(read|seen|typing|presence|track|search|preview|revalidate)\b/.test(new URL(req.url).pathname))
      e.waitUntil(clientUrl(e).then(cu => { try { if (cu && (isCrmFrame(cu) || CRM_SHELLS.includes(new URL(cu).pathname))) return purgeUserData(req); } catch (err) {} }).catch(() => {}));
    return;
  }
  const url = new URL(req.url);

  if (req.mode === 'navigate') {
    if (url.origin === self.location.origin && isShellPath(url.pathname)) {
      const key = abs(shellPathOf(url.pathname));
      // From the device at once; the new version downloads in the background and open pages get
      // {type:'lv-update'} (an idle Chats reloads itself on it, the dashboard offers a refresh).
      e.respondWith(shellRead(e, req, key));
      return;
    }
    if (url.origin === self.location.origin && isCrmFrame(req.url)) {
      e.respondWith(shellRead(e, req, abs(url.pathname)));
      return;
    }
    e.respondWith(
      fetch(req)
        .then(res => {
          const copy = res.clone();
          caches.open(CACHE).then(c => c.put(req, copy)).catch(() => {});
          return res;
        })
        .catch(() => caches.match(req).then(cached => cached || caches.match(OFFLINE_URL)))
    );
    return;
  }

  // The Worker's answers for the light app and Chats.
  if (url.origin === API_ORIGIN) {
    e.respondWith(clientUrl(e).then(cu => {
      if (cu && isCrmFrame(cu)) return apiReadCacheFirst(e, req, cu);
      return fromDevice(e).then(dev => (dev ? apiRead(e, req) : fetch(req)));
    }));
    return;
  }

  if (!['script', 'style', 'font', 'image'].includes(req.destination)) return;
  const sameOrigin = url.origin === self.location.origin;
  if (sameOrigin && (req.destination === 'script' || req.destination === 'style')) {
    e.respondWith(fromDevice(e).then(dev => {
      // Light app / Chats / the Flight CRM's frames: from the cache at once, refreshed in the background.
      if (dev) return shellRead(e, req, null);
      // Everything else: network first — scripts that keep their name across deploys must not be
      // served stale from a first visit (the cache is the offline fallback only).
      return fetch(req)
        .then(res => {
          if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)).catch(() => {}); }
          return res;
        })
        .catch(() => caches.match(req));
    }));
    return;
  }

  e.respondWith(
    caches.match(req).then(cached => cached || fetch(req).then(res => {
      const copy = res.clone();
      caches.open(CACHE).then(c => c.put(req, copy)).catch(() => {});
      return res;
    }).catch(() => cached))
  );
});

// ── messages from the pages ──
self.addEventListener('message', e => {
  const d = e.data || {};
  if (d.type === 'lv-session' && d.token) e.waitUntil(LVOutbox.kvSet('session', { token: d.token, client: d.client || '', at: Date.now() }));
  else if (d.type === 'lv-signout') e.waitUntil(Promise.all([caches.delete(DATA), LVOutbox.clear(), LVOutbox.kvDel('session'), LVOutbox.kvDel('warm')]));
  else if (d.type === 'lv-flush') e.waitUntil(flushAndTell());
  else if (d.type === 'lv-refresh-now') e.waitUntil(backgroundRefresh());
  // The Flight CRM keeps the module pages it can open on this device, so the first open is instant too.
  else if (d.type === 'lv-cache-pages' && Array.isArray(d.pages)) e.waitUntil(caches.open(SHELL).then(async c => {
    for (const p of d.pages.filter(x => FRAME_PAGES.includes(x)).slice(0, FRAME_PAGES.length)) if (!(await c.match(abs(p)))) await cachePage(c, p);
  }).catch(() => {}));
});
async function flushAndTell() {
  const r = await LVOutbox.flush();
  if (r.sent || r.failed.length) await notify({ type: 'lv-outbox', sent: r.sent, left: r.left, failed: r.failed });
  return r;
}
// Refresh the app files and the signed-in user's kept data (most-used reads first).
async function backgroundRefresh() {
  await flushAndTell().catch(() => {});
  await warmShell({ announce: true }).catch(() => {});
  const s = await LVOutbox.kvGet('session');
  const list = (await LVOutbox.kvGet('warm')) || [];
  if (!s?.token || !list.length) return;
  const auth = 'Bearer ' + s.token, c = await caches.open(DATA);
  for (const href of list.slice(0, WARM_MAX)) {
    try {
      const req = new Request(href, { headers: { Authorization: auth } });
      const res = await fetch(req);
      if (res.status === 401) { await LVOutbox.kvDel('session'); return; }
      if (res.ok && /json/.test(res.headers.get('content-type') || '')) await c.put(await dataKey(req), res);
    } catch (e) { return; }   // offline again: stop
  }
  await notify({ type: 'lv-refreshed', at: Date.now() });
}
self.addEventListener('sync', e => { if (e.tag === 'lv-outbox') e.waitUntil(flushAndTell()); });
self.addEventListener('periodicsync', e => { if (e.tag === 'lv-refresh') e.waitUntil(backgroundRefresh()); });

// Inbox Pro alerts. Pushes arrive empty (no message text goes through the push service); the
// service worker asks Leadvyne what to show for this device's subscription.
const IP_WORKER = 'https://leadvyne-api-proxy.leadvyne.workers.dev';
self.addEventListener('push', e => {
  e.waitUntil((async () => {
    let items = [];
    try {
      const sub = await self.registration.pushManager.getSubscription();
      if (sub) {
        const r = await fetch(IP_WORKER + '/inbox-pro/push/pending', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ endpoint: sub.endpoint }) });
        items = ((await r.json().catch(() => ({}))).items) || [];
      }
    } catch (_) {}
    // Browsers require a visible notification for every push.
    if (!items.length) items = [{ title: 'Leadvyne', body: 'New activity in your inbox' }];
    await Promise.all(items.slice(0, 5).map((it, i) => self.registration.showNotification(it.title || 'Leadvyne', {
      body: it.body || '', tag: it.lead_id ? 'lead-' + it.lead_id : 'ip-' + Date.now() + '-' + i, renotify: true,
      icon: 'icons/icon-192.png', badge: 'icons/icon-192.png', data: { lead_id: it.lead_id || null }
    })));
  })());
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const lead = e.notification.data && e.notification.data.lead_id;
  const target = new URL(lead ? 'dashboard.html?lead=' + encodeURIComponent(lead) : 'dashboard.html', self.registration.scope).href;
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const w of wins) {
      if (/\/(dashboard|chats)\.html/.test(w.url)) {
        try { await w.focus(); if (lead) w.postMessage({ type: 'ip-open-lead', lead_id: lead }); return; } catch (_) {}
      }
    }
    await self.clients.openWindow(target);
  })());
});
