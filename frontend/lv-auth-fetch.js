/* Sends the login with every store / module request to the Worker.
   The Worker needs a login for products, store settings, categories, promotions, services, courses…
   (cloudflare-worker/tenant-guard.js) and takes the account from it. These pages have many plain
   fetch() calls to those routes; this adds the header to each one that doesn't already carry it.
   Only ever to our own Worker, and only for those routes. Load it before the page's own scripts. */
(function () {
  'use strict';
  if (window.LVAuthFetch) return;
  var WORKER = 'https://leadvyne-api-proxy.leadvyne.workers.dev';
  var ROUTES = /^\/(ecom\/(client|products|categories|promotions|testimonials|wa-templates|shopify)|bs|attest|ta|edu)(\/|$)/;
  var cidOf = function (t) { try { return String(JSON.parse(atob(String(t).split('.')[0].replace(/-/g, '+').replace(/_/g, '/'))).cid || ''); } catch (e) { return ''; } };
  // This browser's current login; the page's own ?token= when that is the one for the account on screen.
  function token() {
    var q = new URLSearchParams(location.search), own = q.get('token') || '', saved = '';
    try { saved = localStorage.getItem('lv_session') || ''; } catch (e) {}
    var want = q.get('client') || cidOf(own);
    return saved && (!want || cidOf(saved) === want) ? saved : (own || saved);
  }
  var plain = window.fetch;
  window.fetch = function (input, init) {
    try {
      if (typeof input === 'string' && input.indexOf(WORKER + '/') === 0 && ROUTES.test(new URL(input).pathname)) {
        var headers = new Headers((init && init.headers) || {}), t = token();
        if (t && !headers.has('Authorization')) { headers.set('Authorization', 'Bearer ' + t); init = Object.assign({}, init, { headers: headers }); }
      }
    } catch (e) {}
    return plain.call(this, input, init);
  };
  window.LVAuthFetch = { token: token };
})();
