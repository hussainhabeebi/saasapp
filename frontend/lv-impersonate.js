// Admin → "Log in as client" (support view). admin.html opens dashboard.html#imp=<token>&name=<client>.
// The 1-hour owner session (worker.js handleAdminImpersonate, never extended by /session/me) is put
// where the app looks for its session, and whatever session this browser had before is kept aside
// and put back on Exit or when the hour is up. Runs before the page's own scripts read lv_session.
(function () {
  try {
    var KEYS = ['lv_cid', 'lv_session', 'lv_me_email', 'lv_cached_name'];
    var decode = function (t) { try { return JSON.parse(atob(String(t).split('.')[0])); } catch (e) { return null; } };
    var restore = function () {
      var b = {}; try { b = JSON.parse(localStorage.getItem('lv_imp_backup') || '{}'); } catch (e) {}
      KEYS.forEach(function (k) { if (b[k] != null) localStorage.setItem(k, b[k]); else localStorage.removeItem(k); });
      localStorage.removeItem('lv_imp_backup'); localStorage.removeItem('lv_imp');
    };
    window.lvEndImpersonation = function () { restore(); location.href = 'admin.html'; };
    var h = location.hash.replace(/^#/, ''), params = new URLSearchParams(h);
    var tok = params.get('imp');
    if (tok) {
      var p = decode(tok);
      if (p && p.imp && p.cid) {
        if (!localStorage.getItem('lv_imp')) {
          var b = {}; KEYS.forEach(function (k) { b[k] = localStorage.getItem(k); });
          localStorage.setItem('lv_imp_backup', JSON.stringify(b));
        }
        localStorage.setItem('lv_session', tok);
        localStorage.setItem('lv_cid', String(p.cid));
        localStorage.setItem('lv_me_email', String(p.email || ''));
        localStorage.removeItem('lv_cached_name');
        localStorage.setItem('lv_imp', JSON.stringify({ name: params.get('name') || '', email: p.email || '', exp: p.exp }));
      }
      history.replaceState(null, '', location.pathname + location.search);
    }
    var imp = null; try { imp = JSON.parse(localStorage.getItem('lv_imp') || 'null'); } catch (e) {}
    if (!imp) return;
    if (!imp.exp || imp.exp * 1000 < Date.now()) { restore(); return; }
    window.LV_IMPERSONATING = imp;
    setTimeout(function () { restore(); location.reload(); }, imp.exp * 1000 - Date.now());
    var show = function () {
      if (document.getElementById('lv-imp-bar')) return;
      var bar = document.createElement('div');
      bar.id = 'lv-imp-bar';
      bar.setAttribute('role', 'status');
      bar.style.cssText = 'position:fixed;left:50%;bottom:14px;transform:translateX(-50%);z-index:99999;background:#7f1d1d;color:#fff;padding:.55rem .9rem;border-radius:999px;font:600 13px/1.3 Inter,system-ui,sans-serif;box-shadow:0 8px 24px rgba(0,0,0,.3);display:flex;gap:.7rem;align-items:center;max-width:94vw';
      var until = new Date(imp.exp * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
      var txt = document.createElement('span');
      txt.textContent = '👁 Support view — signed in as ' + (imp.name || imp.email) + ' (owner) from Leadvyne Admin · ends ' + until;
      var btn = document.createElement('button');
      btn.id = 'lv-imp-exit';
      btn.textContent = 'Exit';
      btn.style.cssText = 'background:#fff;color:#7f1d1d;border:none;border-radius:999px;padding:.3rem .8rem;font:inherit;cursor:pointer';
      btn.onclick = window.lvEndImpersonation;
      bar.appendChild(txt); bar.appendChild(btn);
      document.body.appendChild(bar);
    };
    if (document.body) show(); else document.addEventListener('DOMContentLoaded', show);
  } catch (e) {}
})();
