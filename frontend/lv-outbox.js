/* ── LV OFFLINE OUTBOX — lead edits made with no connection, sent when it comes back ─────────────
   Shared by the light app (m.html) and the service worker (sw.js, importScripts), so a change made
   offline is sent as soon as the phone is online again — by the page when it's open, or by the
   service worker's Background Sync when it isn't (Android).

   Only lead PATCHes are queued (the CRM's /nocodb/…/records route): setting a field is safe to send
   twice. Anything else that needs the internet (WhatsApp sends, payments) is not queued.
   A call log is queued as "add this call" and merged into the lead's current CallLog when sent, so
   calls logged meanwhile by teammates are never overwritten.

   Storage: IndexedDB 'lv_offline' → 'outbox' (items) and 'kv' (session for the service worker). */
(function (g) {
  var DB = 'lv_offline';
  var dbp = null;
  function db() {
    if (dbp) return dbp;
    dbp = new Promise(function (res) {
      try {
        var r = indexedDB.open(DB, 1);
        r.onupgradeneeded = function () {
          var d = r.result;
          if (!d.objectStoreNames.contains('outbox')) d.createObjectStore('outbox', { keyPath: 'id', autoIncrement: true });
          if (!d.objectStoreNames.contains('kv')) d.createObjectStore('kv');
        };
        r.onsuccess = function () { res(r.result); };
        r.onerror = function () { res(null); };
        r.onblocked = function () { res(null); };
      } catch (e) { res(null); }
    });
    return dbp;
  }
  function tx(store, mode, fn) {
    return db().then(function (d) {
      if (!d) return null;
      return new Promise(function (res) {
        try {
          var t = d.transaction(store, mode), s = t.objectStore(store), out = fn(s);
          t.oncomplete = function () { res(out && 'result' in out ? out.result : out); };
          t.onerror = t.onabort = function () { res(null); };
        } catch (e) { res(null); }
      });
    });
  }
  function all() {
    return tx('outbox', 'readonly', function (s) { return s.getAll(); }).then(function (r) { return (r || []).sort(function (a, b) { return a.id - b.id; }); });
  }
  // Claim one item before sending it, in one IndexedDB transaction: the page and the service
  // worker (Background Sync) can both flush when the connection returns, and only one may send it.
  // A claim older than CLAIM_MS (a sender that died mid-way) can be taken over.
  var CLAIM_MS = 60000;
  function claim(id) {
    return db().then(function (d) {
      if (!d) return null;
      return new Promise(function (res) {
        var got = null;
        try {
          var t = d.transaction('outbox', 'readwrite'), s = t.objectStore('outbox'), q = s.get(id);
          q.onsuccess = function () {
            var it = q.result;
            if (!it || (it.claimedAt && Date.now() - it.claimedAt < CLAIM_MS)) return;
            it.claimedAt = Date.now(); s.put(it); got = it;
          };
          t.oncomplete = function () { res(got); };
          t.onerror = t.onabort = function () { res(null); };
        } catch (e) { res(null); }
      });
    });
  }
  function unclaim(id) {
    return tx('outbox', 'readwrite', function (s) { var q = s.get(id); q.onsuccess = function () { if (q.result) { delete q.result.claimedAt; s.put(q.result); } }; return null; });
  }
  function parseLog(v) { try { var a = typeof v === 'string' ? JSON.parse(v || '[]') : v; return Array.isArray(a) ? a : []; } catch (e) { return []; } }

  var LVOutbox = {
    // Whether a request may wait in the outbox: lead edits only.
    queueable: function (path, method) { return String(method || '').toUpperCase() === 'PATCH' && /\/nocodb\/api\/v2\/tables\/[^/]+\/records$/.test(String(path || '').split('?')[0]); },
    // A failure that means "no connection" (try later) rather than "the server said no".
    isNetworkError: function (e) { return !!e && (e.name === 'TypeError' || e.name === 'AbortError' || /Failed to fetch|NetworkError|Load failed|network/i.test(String(e.message || ''))); },
    add: function (item) {
      var it = { at: new Date().toISOString(), tries: 0, worker: item.worker, path: item.path, method: item.method || 'PATCH', auth: item.auth, body: item.body, appendCall: item.appendCall || null, label: item.label || '' };
      return tx('outbox', 'readwrite', function (s) { return s.add(it); });
    },
    all: all,
    count: function () { return tx('outbox', 'readonly', function (s) { return s.count(); }).then(function (n) { return n || 0; }); },
    remove: function (id) { return tx('outbox', 'readwrite', function (s) { return s.delete(id); }); },
    clear: function () { return tx('outbox', 'readwrite', function (s) { return s.clear(); }); },
    kvSet: function (k, v) { return tx('kv', 'readwrite', function (s) { return s.put(v, k); }); },
    kvGet: function (k) { return tx('kv', 'readonly', function (s) { return s.get(k); }); },
    kvDel: function (k) { return tx('kv', 'readwrite', function (s) { return s.delete(k); }); },
    // Merge one queued call into the lead's current call log (no duplicate if it's already there).
    mergeCall: function (currentLog, entry) {
      var calls = parseLog(currentLog);
      var i = calls.findIndex(function (c) { return c && c.at === entry.at && c.by === entry.by; });
      if (i < 0) calls.unshift(entry);
      // The outcome of a call whose attempt was saved earlier (kmc-phone.js) completes that entry.
      else if (calls[i].outcome === 'Attempted') calls[i] = Object.assign({}, calls[i], entry);
      return JSON.stringify(calls);
    },
    // Sends everything queued, oldest first. fetchImpl defaults to fetch. Returns {sent, left, failed}.
    // A network error stops the run (still offline); a refusal (4xx) drops that item and is reported
    // in `failed` so the page can say which change didn't go through.
    flush: function (fetchImpl) {
      var f = fetchImpl || g.fetch.bind(g), out = { sent: 0, left: 0, failed: [] };
      if (LVOutbox._busy) return LVOutbox._busy;
      LVOutbox._busy = all().then(function (items) {
        var i = 0;
        function next() {
          if (i >= items.length) return out;
          return claim(items[i++].id).then(function (it) { return it ? send(it) : next(); });
        }
        function send(it) {
          var headers = { Authorization: it.auth, 'Content-Type': 'application/json' };
          var body = Promise.resolve(it.body);
          if (it.appendCall && it.body && it.body.Id) {
            var one = it.worker + it.path + '/' + it.body.Id + '?fields=CallLog';
            body = f(one, { headers: { Authorization: it.auth } }).then(function (r) { return r.ok ? r.json() : {}; })
              .then(function (cur) { return Object.assign({}, it.body, { CallLog: LVOutbox.mergeCall(cur && cur.CallLog, it.appendCall) }); });
          }
          return body.then(function (b) {
            return f(it.worker + it.path, { method: it.method, headers: headers, body: JSON.stringify(b) });
          }).then(function (r) {
            if (r.ok) { out.sent++; return LVOutbox.remove(it.id).then(next); }
            if (r.status >= 500 || r.status === 429 || r.status === 401) { out.left = items.length - i + 1; return unclaim(it.id).then(function () { return out; }); }   // try later
            out.failed.push({ label: it.label, status: r.status });
            return LVOutbox.remove(it.id).then(next);
          }, function () { out.left = items.length - i + 1; return unclaim(it.id).then(function () { return out; }); });   // still offline
        }
        return next();
      }).then(function (r) { LVOutbox._busy = null; return r; }, function () { LVOutbox._busy = null; return out; });
      return LVOutbox._busy;
    },
    _busy: null,
  };
  g.LVOutbox = LVOutbox;
})(typeof self !== 'undefined' ? self : this);
