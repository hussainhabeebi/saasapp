// Leadvyne Admin — UI kit shared by every admin script: icons, in-page dialogs (instead of the
// browser's alert / confirm / prompt), the page router behind the sidebar, light/dark theme and
// the Ctrl+K command palette. Loaded first, before admin-core.js.
'use strict';

// ── Icons (Lucide-style line icons, 24×24, ISC licence) ─────────────────────────────────────────
const ICON_PATHS = {
  home: '<path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V21h14V9.5"/><path d="M10 21v-6h4v6"/>',
  alert: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
  users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.9"/><path d="M16 3.1a4 4 0 0 1 0 7.8"/>',
  user: '<path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
  card: '<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20"/>',
  layers: '<path d="m12 2 10 5-10 5L2 7z"/><path d="m2 17 10 5 10-5"/><path d="m2 12 10 5 10-5"/>',
  chart: '<path d="M3 3v18h18"/><path d="M8 17V11"/><path d="M13 17V7"/><path d="M18 17v-4"/>',
  plug: '<path d="M12 22v-5"/><path d="M9 8V2"/><path d="M15 8V2"/><path d="M18 8v4a6 6 0 0 1-12 0V8z"/>',
  tool: '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.8-3.8a6 6 0 0 1-7.9 7.9l-6.9 6.9a2.1 2.1 0 0 1-3-3l6.9-6.9a6 6 0 0 1 7.9-7.9z"/>',
  list: '<path d="M8 6h13"/><path d="M8 12h13"/><path d="M8 18h13"/><path d="M3 6h.01"/><path d="M3 12h.01"/><path d="M3 18h.01"/>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5"/><path d="M21 12H9"/>',
  moon: '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9z"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.9 4.9 1.4 1.4"/><path d="m17.7 17.7 1.4 1.4"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.3 17.7-1.4 1.4"/><path d="m19.1 4.9-1.4 1.4"/>',
  refresh: '<path d="M3 12a9 9 0 0 1 15-6.7L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-15 6.7L3 16"/><path d="M8 16H3v5"/>',
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/><path d="M12 15V3"/>',
  upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m17 8-5-5-5 5"/><path d="M12 3v12"/>',
  edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
  pulse: '<path d="M22 12h-4l-3 9L9 3l-3 9H2"/>',
  chat: '<path d="M21 11.5a8.4 8.4 0 0 1-9 8.5 9 9 0 0 1-4-.9L3 21l1.9-5A8.4 8.4 0 0 1 3 11.5 8.5 8.5 0 0 1 12 3a8.4 8.4 0 0 1 9 8.5z"/>',
  trash: '<path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
  external: '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
  bot: '<rect x="3" y="8" width="18" height="12" rx="2"/><path d="M12 8V4"/><circle cx="12" cy="3" r="1"/><path d="M9 13v2"/><path d="M15 13v2"/>',
  power: '<path d="M12 2v10"/><path d="M18.4 6.6a9 9 0 1 1-12.8 0"/>',
  play: '<path d="m6 3 14 9-14 9z"/>',
  bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.9 1.9 0 0 0 3.4 0"/>',
  database: '<ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5v14a9 3 0 0 0 18 0V5"/><path d="M3 12a9 3 0 0 0 18 0"/>',
  zap: '<path d="M13 2 3 14h9l-1 8 10-12h-9z"/>',
  plus: '<path d="M12 5v14"/><path d="M5 12h14"/>',
  x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  chevronRight: '<path d="m9 18 6-6-6-6"/>',
  chevronLeft: '<path d="m15 18-6-6 6-6"/>',
  menu: '<path d="M4 6h16"/><path d="M4 12h16"/><path d="M4 18h16"/>',
  login: '<path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"/><path d="m10 17 5-5-5-5"/><path d="M15 12H3"/>',
  pause: '<rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/>',
  coins: '<circle cx="8" cy="8" r="6"/><path d="M18.1 10.4A6 6 0 1 1 10.3 18"/><path d="M7 6h1v4"/>',
  megaphone: '<path d="m3 11 18-5v12L3 14z"/><path d="M11.6 16.8a3 3 0 1 1-5.8-1.6"/>',
  tag: '<path d="M12.6 2.6A2 2 0 0 0 11.2 2H4a2 2 0 0 0-2 2v7.2a2 2 0 0 0 .6 1.4l8.7 8.7a2.4 2.4 0 0 0 3.4 0l6.6-6.6a2.4 2.4 0 0 0 0-3.4z"/><circle cx="7.5" cy="7.5" r="1.5"/>',
  bookmark: '<path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/>',
  clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
  key: '<circle cx="7.5" cy="15.5" r="5.5"/><path d="m21 2-9.6 9.6"/><path d="m15.5 7.5 3 3L22 7l-3-3"/>',
  grid: '<rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/>',
  table: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18"/><path d="M3 15h18"/><path d="M9 3v18"/>',
  copy: '<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  mail: '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="m22 7-10 6L2 7"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/>',
  wallet: '<path d="M19 7V5a2 2 0 0 0-2-2H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2"/><path d="M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4"/>',
  briefcase: '<rect x="2" y="7" width="20" height="14" rx="2"/><path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"/>',
  info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
  more: '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
  arrowUp: '<path d="m5 12 7-7 7 7"/><path d="M12 19V5"/>',
  arrowDown: '<path d="M12 5v14"/><path d="m19 12-7 7-7-7"/>',
  sort: '<path d="m7 15 5 5 5-5"/><path d="m7 9 5-5 5 5"/>',
  columns: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 3v18"/><path d="M15 3v18"/>',
  rows: '<path d="M3 6h18"/><path d="M3 12h18"/><path d="M3 18h18"/>',
};
function icon(name, size = 16, cls = '') {
  const p = ICON_PATHS[name] || ICON_PATHS.info;
  return `<svg class="ic ${cls}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;
}
// Fills every [data-icon] element's leading icon (used by the static markup in admin.html).
function uiHydrateIcons(root = document) {
  root.querySelectorAll('[data-icon]:not([data-icon-done])').forEach(el => {
    el.insertAdjacentHTML('afterbegin', icon(el.dataset.icon, Number(el.dataset.iconSize) || 16));
    el.dataset.iconDone = '1';
  });
}

// ── Dialogs ─────────────────────────────────────────────────────────────────────────────────────
// One promise-based dialog in place of alert / confirm / prompt. Message text keeps its line breaks.
let _uiDlgResolve = null;
function _uiDlgEnsure() {
  if (document.getElementById('ui-dlg')) return;
  document.body.insertAdjacentHTML('beforeend', `
    <div id="ui-dlg" class="overlay hidden" role="dialog" aria-modal="true" aria-labelledby="ui-dlg-title">
      <div class="edit-modal ui-dlg-card">
        <div class="edit-modal-header"><h2 id="ui-dlg-title"></h2></div>
        <div class="edit-modal-body"><div id="ui-dlg-msg"></div><input id="ui-dlg-input" class="ui-input hidden" autocomplete="off"></div>
        <div class="edit-modal-footer"><button class="btn-cancel" id="ui-dlg-cancel">Cancel</button><button class="btn-save" id="ui-dlg-ok">OK</button></div>
      </div>
    </div>`);
  const close = v => { document.getElementById('ui-dlg').classList.add('hidden'); const r = _uiDlgResolve; _uiDlgResolve = null; if (r) r(v); };
  document.getElementById('ui-dlg-ok').addEventListener('click', () => {
    const inp = document.getElementById('ui-dlg-input');
    close(inp.classList.contains('hidden') ? true : inp.value);
  });
  document.getElementById('ui-dlg-cancel').addEventListener('click', () => close(document.getElementById('ui-dlg-input').classList.contains('hidden') ? false : null));
  document.getElementById('ui-dlg').addEventListener('keydown', e => {
    if (e.key === 'Escape') { e.stopPropagation(); document.getElementById('ui-dlg-cancel').click(); }
    if (e.key === 'Enter' && e.target.id === 'ui-dlg-input') document.getElementById('ui-dlg-ok').click();
  });
}
function _uiDialog({ title, message, okLabel = 'OK', cancelLabel = 'Cancel', danger = false, input = false, value = '', placeholder = '', alertOnly = false, html = false }) {
  _uiDlgEnsure();
  if (_uiDlgResolve) _uiDlgResolve(input ? null : false);
  const el = document.getElementById('ui-dlg');
  document.getElementById('ui-dlg-title').textContent = title || (alertOnly ? 'Notice' : input ? 'Enter a value' : 'Are you sure?');
  // html: the caller has escaped every value it put in (used for short formatted summaries).
  if (html) document.getElementById('ui-dlg-msg').innerHTML = message || ''; else document.getElementById('ui-dlg-msg').textContent = message || '';
  const inp = document.getElementById('ui-dlg-input');
  inp.classList.toggle('hidden', !input); inp.value = value || ''; inp.placeholder = placeholder || '';
  const ok = document.getElementById('ui-dlg-ok');
  ok.textContent = okLabel; ok.classList.toggle('btn-danger', !!danger);
  const cancel = document.getElementById('ui-dlg-cancel');
  cancel.textContent = cancelLabel; cancel.classList.toggle('hidden', alertOnly);
  el.classList.remove('hidden');
  setTimeout(() => (input ? inp : ok).focus(), 0);
  return new Promise(r => { _uiDlgResolve = r; });
}
const uiConfirm = (message, opts = {}) => _uiDialog({ ...opts, message });
const uiAlert = (message, opts = {}) => _uiDialog({ ...opts, message, alertOnly: true, okLabel: opts.okLabel || 'OK' });
const uiPrompt = (message, opts = {}) => _uiDialog({ ...opts, message, input: true });

// ── Theme ───────────────────────────────────────────────────────────────────────────────────────
function uiTheme() { return localStorage.getItem('lv_admin_theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'); }
function uiApplyTheme(t = uiTheme()) {
  document.documentElement.dataset.theme = t;
  const b = document.getElementById('theme-toggle');
  if (b) b.innerHTML = icon(t === 'dark' ? 'sun' : 'moon') + `<span>${t === 'dark' ? 'Light mode' : 'Dark mode'}</span>`;
}
function uiToggleTheme() { const t = uiTheme() === 'dark' ? 'light' : 'dark'; localStorage.setItem('lv_admin_theme', t); uiApplyTheme(t); }
uiApplyTheme();

// ── Pages ───────────────────────────────────────────────────────────────────────────────────────
// Each page: { title, el (id), onShow(param) }. The URL hash (#/clients, #/client/12) is the
// source of truth, so the browser's back button and reloading both work.
const UI_PAGES = {};
let uiCurrentPage = null;
function uiRegisterPage(name, def) { UI_PAGES[name] = def; }
function uiGo(name, param) {
  const h = '#/' + name + (param != null && param !== '' ? '/' + encodeURIComponent(param) : '');
  if (location.hash === h) uiShowRoute(); else location.hash = h;
}
function uiRouteFromHash() {
  const [, name, param] = (location.hash || '').match(/^#\/([a-z-]+)(?:\/(.+))?$/) || [];
  return { name: UI_PAGES[name] ? name : 'overview', param: param ? decodeURIComponent(param) : null };
}
function uiShowRoute() {
  if (!document.body.classList.contains('signed-in')) return;
  const { name, param } = uiRouteFromHash();
  const def = UI_PAGES[name];
  if (def.allowed && !def.allowed()) { uiGo('overview'); return; }
  uiCurrentPage = name;
  for (const [n, d] of Object.entries(UI_PAGES)) {
    const el = document.getElementById(d.el);
    if (!el) continue;
    if (d.el === 'main') el.classList.toggle('visible', n === name);
    else if (d.el !== def.el) el.classList.add('hidden');
  }
  const el = document.getElementById(def.el);
  if (def.el !== 'main') el?.classList.remove('hidden');
  document.querySelectorAll('.nav-item').forEach(b => b.classList.toggle('active', b.dataset.page === (def.nav || name)));
  document.getElementById('page-title').textContent = typeof def.title === 'function' ? def.title(param) : def.title;
  document.title = `${document.getElementById('page-title').textContent} · Leadvyne Admin`;
  document.body.dataset.page = name;
  document.getElementById('app')?.classList.remove('nav-open');
  document.querySelector('.app-content')?.scrollTo?.(0, 0);
  try { def.onShow?.(param); } catch (e) { console.error(e); }
}
window.addEventListener('hashchange', uiShowRoute);

// ── Command palette (Ctrl/⌘+K) ──────────────────────────────────────────────────────────────────
// Jump to a page or a client (name, email, phone, #id), or run a common action on a client.
let _cmdkItems = [], _cmdkSel = 0;
function _cmdkEnsure() {
  if (document.getElementById('cmdk')) return;
  document.body.insertAdjacentHTML('beforeend', `
    <div id="cmdk" class="overlay cmdk-overlay hidden" role="dialog" aria-modal="true" aria-label="Command palette">
      <div class="cmdk">
        <div class="cmdk-in">${icon('search', 18)}<input id="cmdk-input" placeholder="Search clients, pages and actions…" autocomplete="off"><kbd>Esc</kbd></div>
        <div id="cmdk-list" class="cmdk-list" role="listbox"></div>
        <div class="cmdk-foot"><span><kbd>↑</kbd><kbd>↓</kbd> to move</span><span><kbd>Enter</kbd> to open</span><span><kbd>Ctrl</kbd>+<kbd>K</kbd> anywhere</span></div>
      </div>
    </div>`);
  const ov = document.getElementById('cmdk'), inp = document.getElementById('cmdk-input');
  ov.addEventListener('click', e => { if (e.target === ov) uiCloseCmdk(); });
  inp.addEventListener('input', () => { _cmdkSel = 0; _cmdkRender(); });
  inp.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown') { _cmdkSel = Math.min(_cmdkSel + 1, _cmdkItems.length - 1); _cmdkRender(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { _cmdkSel = Math.max(_cmdkSel - 1, 0); _cmdkRender(); e.preventDefault(); }
    else if (e.key === 'Enter') { const it = _cmdkItems[_cmdkSel]; if (it) { uiCloseCmdk(); it.run(); } e.preventDefault(); }
    else if (e.key === 'Escape') uiCloseCmdk();
  });
}
function _cmdkResults(q) {
  q = q.trim().toLowerCase();
  const out = [];
  const pages = Object.entries(UI_PAGES).filter(([, d]) => d.inPalette !== false && (!d.allowed || d.allowed()));
  for (const [n, d] of pages) {
    const t = typeof d.title === 'function' ? d.title() : d.title;
    if (!q || t.toLowerCase().includes(q)) out.push({ group: 'Pages', icon: d.icon || 'chevronRight', label: t, run: () => uiGo(n) });
  }
  const clients = typeof allClients !== 'undefined' ? allClients : [];
  if (q) {
    const digits = q.replace(/\D/g, '');
    const hits = clients.filter(c => {
      const hay = `${c.client_name || ''} ${c.authentik_email || ''} ${c.billing_email || ''} #${c.Id}`.toLowerCase();
      return hay.includes(q.replace(/^id[: ]*/, '')) || (digits.length >= 4 && String(c.phone || c.wa_display_phone || '').replace(/\D/g, '').includes(digits));
    }).slice(0, 8);
    for (const c of hits) {
      const name = c.client_name || 'Client #' + c.Id;
      out.push({ group: 'Clients', icon: 'briefcase', label: name, hint: `#${c.Id} · ${c.authentik_email || ''}`, run: () => uiGo('client', c.Id) });
    }
    if (hits.length === 1) {
      const c = hits[0], name = c.client_name || 'Client #' + c.Id;
      const acts = [
        ['users', `Manage users of ${name}`, () => openUsersModal(c.Id)],
        ['pulse', `Run health checks for ${name}`, () => runClientHealth(c.Id, true)],
        ['edit', `Edit ${name}`, () => openEditModal(c.Id)],
        ['login', `Log in as ${name}`, () => typeof auImpersonate === 'function' && auImpersonate(c.Id)],
      ];
      for (const [ic, label, run] of acts) out.push({ group: 'Actions', icon: ic, label, run });
    }
  }
  if (!q || 'dark light theme'.includes(q)) out.push({ group: 'Settings', icon: 'moon', label: 'Switch light / dark mode', run: uiToggleTheme });
  return out;
}
function _cmdkRender() {
  const q = document.getElementById('cmdk-input').value;
  _cmdkItems = _cmdkResults(q);
  const list = document.getElementById('cmdk-list');
  if (!_cmdkItems.length) { list.innerHTML = '<div class="cmdk-empty">No matches.</div>'; return; }
  let group = '';
  list.innerHTML = _cmdkItems.map((it, i) => {
    const head = it.group !== group ? `<div class="cmdk-group">${escHtml(group = it.group)}</div>` : '';
    return `${head}<div class="cmdk-item ${i === _cmdkSel ? 'sel' : ''}" role="option" data-i="${i}">${icon(it.icon)}<span class="cmdk-label">${escHtml(it.label)}</span>${it.hint ? `<span class="cmdk-hint">${escHtml(it.hint)}</span>` : ''}</div>`;
  }).join('');
  list.querySelectorAll('.cmdk-item').forEach(el => el.addEventListener('click', () => { const it = _cmdkItems[Number(el.dataset.i)]; uiCloseCmdk(); it.run(); }));
  list.querySelector('.sel')?.scrollIntoView({ block: 'nearest' });
}
function uiOpenCmdk() {
  if (!document.body.classList.contains('signed-in')) return;
  _cmdkEnsure();
  document.getElementById('cmdk').classList.remove('hidden');
  const inp = document.getElementById('cmdk-input');
  inp.value = ''; _cmdkSel = 0; _cmdkRender(); inp.focus();
}
function uiCloseCmdk() { document.getElementById('cmdk')?.classList.add('hidden'); }
document.addEventListener('keydown', e => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); uiOpenCmdk(); }
  else if (e.key === '/' && !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '') && !document.activeElement?.isContentEditable) { e.preventDefault(); uiOpenCmdk(); }
});

// ── Small shared helpers ────────────────────────────────────────────────────────────────────────
function uiEmpty(text, ic = 'info') { return `<div class="empty-state">${icon(ic, 28)}<p>${text}</p></div>`; }
function uiSkeletonRows(n = 4) { return Array.from({ length: n }, () => '<div class="skel skel-line"></div>').join(''); }
function uiTimeAgo(ts) {
  if (!ts) return 'never';
  const d = Date.now() - new Date(ts).getTime();
  if (d < 60000) return 'just now';
  if (d < 3600000) return Math.floor(d / 60000) + 'm ago';
  if (d < 86400000) return Math.floor(d / 3600000) + 'h ago';
  if (d < 30 * 86400000) return Math.floor(d / 86400000) + 'd ago';
  return new Date(ts).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}
function uiCsvDownload(name, cols, rows) {
  const cell = v => { const s = String(v ?? ''); const safe = /^[=+\-@]/.test(s) ? "'" + s : s; return /[",\n\r]/.test(safe) || safe !== s ? `"${safe.replace(/"/g, '""')}"` : safe; };
  const csv = [cols.map(c => cell(c.label)).join(','), ...rows.map(r => cols.map(c => cell(typeof c.get === 'function' ? c.get(r) : r[c.key])).join(','))].join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
