const CACHE = 'lv-v19';
const OFFLINE_URL = '/offline.html';
const ASSETS = [
  OFFLINE_URL,
  'https://cdn.jsdelivr.net/npm/chart.js@4.4.0/dist/chart.umd.min.js',
  'https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@500;600;700&family=Inter:wght@400;500;600&family=JetBrains+Mono:wght@400;500&display=swap'
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS).catch(()=>{})));
  self.skipWaiting();
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))));
  self.clients.claim();
});

self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;

  if (e.request.mode === 'navigate') {
    e.respondWith(
      fetch(e.request)
        .then(res => {
          const copy = res.clone();
          caches.open(CACHE).then(c => c.put(e.request, copy)).catch(()=>{});
          return res;
        })
        .catch(() => caches.match(e.request).then(cached => cached || caches.match(OFFLINE_URL)))
    );
    return;
  }

  if (!['script', 'style', 'font', 'image'].includes(e.request.destination)) return;

  // The app's own scripts and stylesheets (accounting-ledger.js, ads-report.js, …) keep their
  // name across deploys, so cache-first served the copy from a phone's FIRST visit forever —
  // a new page with old code. Network-first keeps them current; the cache is the offline
  // fallback only. Versioned CDN files, fonts and images stay cache-first below.
  const sameOrigin = new URL(e.request.url).origin === self.location.origin;
  if (sameOrigin && (e.request.destination === 'script' || e.request.destination === 'style')) {
    e.respondWith(
      fetch(e.request)
        .then(res => {
          if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)).catch(()=>{}); }
          return res;
        })
        .catch(() => caches.match(e.request))
    );
    return;
  }

  e.respondWith(
    caches.match(e.request).then(cached => cached || fetch(e.request).then(res => {
      const copy = res.clone();
      caches.open(CACHE).then(c => c.put(e.request, copy)).catch(()=>{});
      return res;
    }).catch(() => cached))
  );
});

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
