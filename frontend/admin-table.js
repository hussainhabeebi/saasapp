// Admin → Clients, table view: a data grid with sortable columns, a column chooser, two row
// densities, paging, row selection (shift-click selects a range), keyboard moves (↑ ↓ Enter, x to
// select) and a row menu. Clicking a row opens the client's page. Replaces renderClientsTable from
// admin-users.js; the bulk bar, CSV export and selection set (auSelected) are shared with it.

const CT_KEYS = { sort: 'lv_admin_tsort', cols: 'lv_admin_tcols', density: 'lv_admin_tdensity', size: 'lv_admin_tsize' };
const ctLoad = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch (e) { return d; } };
const ctSave = (k, v) => localStorage.setItem(k, JSON.stringify(v));
let ctPage = 0, ctLastAnchor = null, ctFocusId = null, ctMenuFor = null, ctMenuBtn = null;

function ctBill(c) { return (billingData?.clients || []).find(x => x.Id == c.Id) || null; }
function ctPlanName(c) {
  const b = ctBill(c);
  if (b?.plan_name) return b.plan_name;
  return c.plan_tier && PLAN_TIER_LABELS[c.plan_tier] ? PLAN_TIER_LABELS[c.plan_tier] : 'Legacy';
}
function ctMrr(c) { const b = ctBill(c); return b?.mrr ? { v: Number(b.mrr), cur: b.currency } : null; }
function ctSeenMs(c) { return c.last_seen ? new Date(c.last_seen).getTime() : 0; }
// Avatar tint: a stable pick per client from six soft hues (identity only; the name sits beside it).
function ctTint(c) { let h = 0; for (const ch of String(c.client_name || c.Id)) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return h % 6; }
function ctInitials(c) {
  const w = String(c.client_name || '?').trim().split(/\s+/).filter(Boolean);
  return ((w[0] || '?')[0] + (w.length > 1 ? w[w.length - 1][0] : (w[0] || '')[1] || '')).toUpperCase();
}

// Columns: key, header, how to sort it, whether it can be hidden and whether it shows by default.
const CT_COLS = [
  { key: 'client', label: 'Client', sort: c => (c.client_name || '').toLowerCase(), fixed: true },
  { key: 'status', label: 'Status', sort: c => (c.active === 'Yes' ? 0 : 2) + (isAiOff(c) || isTrialExpired(c) ? 1 : 0) },
  { key: 'plan', label: 'Plan', sort: c => ctPlanName(c).toLowerCase() },
  { key: 'mrr', label: 'MRR', num: true, sort: c => ctMrr(c)?.v ?? -1 },
  { key: 'health', label: 'Health', sort: c => ({ fail: 0, warn: 1, none: 2, ok: 3 })[clientHealth(c)] },
  { key: 'setup', label: 'Setup', sort: c => auOnboarding(c).done },
  { key: 'users', label: 'Users', num: true, sort: c => auUserCount(c) },
  { key: 'leads', label: 'Leads', num: true, sort: c => leadCounts[c.Id] ?? -1 },
  { key: 'signup', label: 'Signed up', sort: c => (auSignupDate(c) ? new Date(auSignupDate(c)).getTime() : 0), hidden: true },
  { key: 'seen', label: 'Last seen', sort: ctSeenMs },
];
function ctVisibleCols() {
  const chosen = ctLoad(CT_KEYS.cols, null);
  return CT_COLS.filter(col => col.fixed || (chosen ? chosen.includes(col.key) : !col.hidden));
}

function ctCell(col, c) {
  const active = c.active === 'Yes';
  switch (col.key) {
    case 'client': return `<td class="ct-client"><div class="ct-id">
        <span class="ct-av t${ctTint(c)}" aria-hidden="true">${escHtml(ctInitials(c))}</span>
        <div class="ct-name"><div><a href="#/client/${c.Id}" class="ct-link">${escHtml(c.client_name || 'Unnamed')}</a><span class="ct-num">#${c.Id}</span>${auTagChips(c)}</div>
        <div class="ct-sub">${escHtml(c.authentik_email || '—')}${c.industry ? ` · ${escHtml(c.industry)}` : ''}</div></div></div></td>`;
    case 'status': {
      const extra = isAiOff(c) ? '<span class="ct-pill warn">AI off</span>' : isTrialExpired(c) ? '<span class="ct-pill warn">Trial expired</span>' : '';
      return `<td><span class="ct-pill ${active ? 'ok' : 'off'}"><i></i>${active ? 'Active' : 'Suspended'}</span>${extra}</td>`;
    }
    case 'plan': {
      const b = ctBill(c), st = String(b?.plan_status || c.plan_status || '').toLowerCase();
      const stCls = ['past_due', 'unpaid', 'incomplete'].includes(st) ? 'bad' : st === 'trialing' ? 'info' : st === 'canceled' ? 'off' : '';
      const plan = ctPlanName(c);
      return `<td><div class="${plan === 'Legacy' ? 'ct-muted' : ''}">${escHtml(plan)}</div>${st && st !== 'active' ? `<span class="ct-pill sm ${stCls}">${escHtml(st.replace(/_/g, ' '))}</span>` : ''}</td>`;
    }
    case 'mrr': { const m = ctMrr(c); return `<td class="num">${m ? fmtMoney(m.v, m.cur) : '<span class="ct-muted">—</span>'}</td>`; }
    case 'health': {
      const h = clientHealth(c);
      return `<td><button class="ct-health ${h}" data-health="${c.Id}" title="${escHtml(c.integration_health_checked_at ? 'Checked ' + formatLastSeen(c.integration_health_checked_at) : 'Open health checks')}"><i></i>${HEALTH_LABELS[h]}</button></td>`;
    }
    case 'setup': {
      const o = auOnboarding(c);
      const tip = o.steps.map(x => `${x.done ? '✓' : x.done === null ? '…' : '○'} ${x.label}`).join('\n');
      return `<td><div class="ct-setup ${o.done >= o.total ? 'done' : o.done <= 1 ? 'low' : ''}" title="${escHtml(tip)}">
        <span class="ct-bar">${o.steps.map((x, i) => `<b class="${i < o.done ? 'on' : ''}"></b>`).join('')}</span><span>${o.done}/${o.total}</span></div></td>`;
    }
    case 'users': return `<td class="num"><button class="ct-users" data-users="${c.Id}" title="Manage users">${icon('users', 14)}${auUserCount(c)}</button></td>`;
    case 'leads': return `<td class="num">${leadCounts[c.Id] == null ? '<span class="ct-muted">—</span>' : Number(leadCounts[c.Id]).toLocaleString('en-IN')}</td>`;
    case 'signup': return `<td class="ct-date">${auFmtDate(auSignupDate(c))}</td>`;
    case 'seen': {
      const ms = ctSeenMs(c), fresh = ms && Date.now() - ms < 86400000, stale = !ms || Date.now() - ms > 14 * 86400000;
      return `<td class="ct-date ${fresh ? 'fresh' : stale ? 'stale' : ''}" title="${ms ? escHtml(new Date(ms).toLocaleString('en-GB')) : ''}">${escHtml(formatLastSeen(c.last_seen))}</td>`;
    }
  }
  return '<td></td>';
}

function ctSorted(clients) {
  const s = ctLoad(CT_KEYS.sort, null);
  const col = s && CT_COLS.find(x => x.key === s.key);
  if (!col) return clients;
  const dir = s.dir === 'desc' ? -1 : 1;
  return clients.map((c, i) => [c, col.sort(c), i]).sort((a, b) => (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : a[2] - b[2]) * dir).map(x => x[0]);
}

function renderClientsTable(input) {
  const focusRow = document.activeElement?.closest?.('#client-grid tr[data-row]') === document.activeElement ? document.activeElement.dataset.row : null;
  const clients = ctSorted(input);
  const cols = ctVisibleCols();
  const size = ctLoad(CT_KEYS.size, 50), pages = Math.max(1, Math.ceil(clients.length / size));
  ctPage = Math.min(ctPage, pages - 1);
  const shown = clients.slice(ctPage * size, ctPage * size + size);
  const sort = ctLoad(CT_KEYS.sort, null);
  const density = ctLoad(CT_KEYS.density, 'comfortable');

  const visibleIds = input.map(c => String(c.Id));
  [...auSelected].forEach(id => { if (!visibleIds.includes(id)) auSelected.delete(id); });
  const pageIds = shown.map(c => String(c.Id));
  const pageOn = pageIds.filter(id => auSelected.has(id)).length;

  const head = cols.map(col => {
    const on = sort?.key === col.key;
    return `<th class="${col.num ? 'num' : ''} ${col.key === 'client' ? 'ct-client' : ''}" aria-sort="${on ? (sort.dir === 'desc' ? 'descending' : 'ascending') : 'none'}">
      <button class="ct-sort ${on ? 'on' : ''}" data-sort="${col.key}">${escHtml(col.label)}${icon(on ? (sort.dir === 'desc' ? 'arrowDown' : 'arrowUp') : 'sort', 12)}</button></th>`;
  }).join('');

  const rows = shown.map(c => {
    const id = String(c.Id), sel = auSelected.has(id);
    const h = clientHealth(c), bad = c.active !== 'Yes' ? 'off' : h === 'fail' ? 'bad' : h === 'warn' ? 'warn' : '';
    return `<tr id="row-${c.Id}" data-row="${c.Id}" class="${sel ? 'sel' : ''} ${bad ? 'flag-' + bad : ''}" tabindex="${id === String(ctFocusId ?? pageIds[0]) ? 0 : -1}">
      <td class="ct-check"><input type="checkbox" class="au-sel" data-sel="${c.Id}" ${sel ? 'checked' : ''} aria-label="Select ${escHtml(c.client_name || '')}"></td>
      ${cols.map(col => ctCell(col, c)).join('')}
      <td class="ct-acts">
        <button class="ct-ic" data-imp="${c.Id}" title="Log in as client" aria-label="Log in as client">${icon('login', 15)}</button>
        <button class="ct-ic" data-menu="${c.Id}" title="More actions" aria-label="More actions" aria-haspopup="menu">${icon('more', 15)}</button>
        <button class="ct-ic ct-open" data-open="${c.Id}" title="Open client" aria-label="Open client">${icon('chevronRight', 15)}</button>
      </td></tr>`;
  }).join('');

  const from = clients.length ? ctPage * size + 1 : 0, to = Math.min(clients.length, (ctPage + 1) * size);
  // A background refresh (billing, lead counts) must not close the column chooser while it is in use.
  const colsOpen = document.getElementById('ct-cols')?.classList.contains('hidden') === false;
  grid.innerHTML = `${auBulkBarHtml()}<div class="ct-card ${density === 'compact' ? 'compact' : ''}" style="grid-column:1/-1">
    <div class="ct-tools">
      <span class="ct-count"><b>${clients.length}</b> client${clients.length === 1 ? '' : 's'}${sort ? ` · sorted by ${escHtml(CT_COLS.find(x => x.key === sort.key)?.label || '')} <button class="ct-link-btn" id="ct-unsort">clear</button>` : ''}</span>
      <span class="grow"></span>
      <div class="ct-seg" role="group" aria-label="Row density">
        <button data-density="comfortable" class="${density !== 'compact' ? 'on' : ''}" title="Comfortable rows">${icon('rows', 14)}Comfortable</button>
        <button data-density="compact" class="${density === 'compact' ? 'on' : ''}" title="Compact rows">${icon('list', 14)}Compact</button>
      </div>
      <div class="ct-pop-wrap"><button class="btn-mini" id="ct-cols-btn" aria-haspopup="true" aria-expanded="${colsOpen}">${icon('columns', 14)}Columns</button>
        <div class="ct-pop ${colsOpen ? '' : 'hidden'}" id="ct-cols">${CT_COLS.filter(c => !c.fixed).map(col => `<label><input type="checkbox" data-col="${col.key}" ${cols.includes(col) ? 'checked' : ''}>${escHtml(col.label)}</label>`).join('')}</div></div>
    </div>
    <div class="ct-scroll"><table class="au-clients-table ct-table">
      <thead><tr><th class="ct-check"><input type="checkbox" id="au-sel-all" ${pageIds.length && pageOn === pageIds.length ? 'checked' : ''} aria-label="Select all on this page"></th>${head}<th class="ct-acts"><span class="sr-only">Actions</span></th></tr></thead>
      <tbody>${rows}</tbody></table></div>
    <div class="ct-foot">
      <span>${from}–${to} of ${clients.length}</span>
      <span class="grow"></span>
      <label class="ct-size">Rows per page <select id="ct-size">${[25, 50, 100].map(n => `<option ${n === size ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
      <button class="ct-ic" id="ct-prev" ${ctPage === 0 ? 'disabled' : ''} aria-label="Previous page">${icon('chevronLeft', 16)}</button>
      <span class="ct-pg">${ctPage + 1} / ${pages}</span>
      <button class="ct-ic" id="ct-next" ${ctPage >= pages - 1 ? 'disabled' : ''} aria-label="Next page">${icon('chevronRight', 16)}</button>
    </div></div>`;
  if (pageOn && pageOn < pageIds.length) document.getElementById('au-sel-all').indeterminate = true;
  ctWire(clients, shown);
  auWireBulkBar();
  if (focusRow) document.getElementById(`row-${focusRow}`)?.focus();
}

function ctWire(clients, shown) {
  const $ = s => grid.querySelector(s);
  grid.querySelectorAll('[data-sort]').forEach(b => b.addEventListener('click', () => {
    const cur = ctLoad(CT_KEYS.sort, null), k = b.dataset.sort;
    const numeric = CT_COLS.find(x => x.key === k)?.num || ['seen', 'signup', 'health'].includes(k);
    // First click: the useful direction (numbers and dates high first); second flips; third clears.
    const first = numeric && k !== 'health' ? 'desc' : 'asc';
    const next = cur?.key !== k ? { key: k, dir: first } : cur.dir === first ? { key: k, dir: first === 'asc' ? 'desc' : 'asc' } : null;
    next ? ctSave(CT_KEYS.sort, next) : localStorage.removeItem(CT_KEYS.sort);
    ctPage = 0; renderClientsView();
  }));
  $('#ct-unsort')?.addEventListener('click', () => { localStorage.removeItem(CT_KEYS.sort); renderClientsView(); });
  grid.querySelectorAll('[data-density]').forEach(b => b.addEventListener('click', () => { ctSave(CT_KEYS.density, b.dataset.density); renderClientsView(); }));
  const colsBtn = $('#ct-cols-btn'), colsPop = $('#ct-cols');
  colsBtn.addEventListener('click', e => { e.stopPropagation(); colsPop.classList.toggle('hidden'); colsBtn.setAttribute('aria-expanded', String(!colsPop.classList.contains('hidden'))); });
  colsPop.addEventListener('click', e => e.stopPropagation());
  colsPop.querySelectorAll('[data-col]').forEach(cb => cb.addEventListener('change', () => {
    ctSave(CT_KEYS.cols, [...colsPop.querySelectorAll('[data-col]:checked')].map(x => x.dataset.col));
    renderClientsView();
  }));
  $('#ct-size').addEventListener('change', e => { ctSave(CT_KEYS.size, Number(e.target.value)); ctPage = 0; renderClientsView(); });
  $('#ct-prev').addEventListener('click', () => { ctPage--; renderClientsView(); });
  $('#ct-next').addEventListener('click', () => { ctPage++; renderClientsView(); });

  grid.querySelectorAll('[data-health]').forEach(b => b.addEventListener('click', () => openHealthModal(b.dataset.health)));
  grid.querySelectorAll('[data-users]').forEach(b => b.addEventListener('click', () => openUsersModal(b.dataset.users)));
  grid.querySelectorAll('[data-imp]').forEach(b => b.addEventListener('click', () => auImpersonate(b.dataset.imp)));
  grid.querySelectorAll('[data-open]').forEach(b => b.addEventListener('click', () => uiGo('client', b.dataset.open)));
  grid.querySelectorAll('[data-menu]').forEach(b => b.addEventListener('click', e => { e.stopPropagation(); ctOpenMenu(b); }));
  if (ctMenuFor) { const b = grid.querySelector(`[data-menu="${ctMenuFor}"]`); if (b) { ctMenuBtn = b; ctPlaceMenu(); } else ctCloseMenu(); }

  // Selection: a click toggles one row; shift-click selects every row between it and the last one.
  const order = shown.map(c => String(c.Id));
  grid.querySelectorAll('[data-sel]').forEach(cb => cb.addEventListener('click', e => {
    const id = cb.dataset.sel;
    if (e.shiftKey && ctLastAnchor && order.includes(ctLastAnchor)) {
      const [a, b] = [order.indexOf(ctLastAnchor), order.indexOf(id)].sort((x, y) => x - y);
      order.slice(a, b + 1).forEach(x => cb.checked ? auSelected.add(x) : auSelected.delete(x));
    } else cb.checked ? auSelected.add(id) : auSelected.delete(id);
    ctLastAnchor = id; ctFocusId = id;
    renderClientsView();
  }));
  document.getElementById('au-sel-all').addEventListener('change', e => { order.forEach(id => e.target.checked ? auSelected.add(id) : auSelected.delete(id)); renderClientsView(); });

  // A click anywhere else on a row opens the client.
  grid.querySelectorAll('tr[data-row]').forEach(tr => {
    tr.addEventListener('click', e => {
      if (e.target.closest('button,a,input,select,label,.chip')) return;
      if (window.getSelection()?.toString()) return;
      uiGo('client', tr.dataset.row);
    });
    tr.addEventListener('keydown', e => ctRowKey(e, tr));
    tr.addEventListener('focus', () => { ctFocusId = tr.dataset.row; });
  });
}

function ctRowKey(e, tr) {
  if (e.target !== tr) return;
  const move = d => { const n = d > 0 ? tr.nextElementSibling : tr.previousElementSibling; if (n) { tr.tabIndex = -1; n.tabIndex = 0; n.focus(); } };
  if (e.key === 'ArrowDown' || e.key === 'j') { e.preventDefault(); move(1); }
  else if (e.key === 'ArrowUp' || e.key === 'k') { e.preventDefault(); move(-1); }
  else if (e.key === 'Enter') { e.preventDefault(); uiGo('client', tr.dataset.row); }
  else if (e.key === 'x' || e.key === ' ') {
    e.preventDefault();
    const id = tr.dataset.row; auSelected.has(id) ? auSelected.delete(id) : auSelected.add(id);
    ctFocusId = id; ctLastAnchor = id; renderClientsView();
    document.querySelector(`tr[data-row="${id}"]`)?.focus();
  }
}

// Row menu: the less frequent actions, so the row itself stays calm.
function ctCloseMenu() { document.getElementById('ct-menu')?.remove(); ctMenuFor = null; ctMenuBtn = null; }
function ctPlaceMenu() {
  const m = document.getElementById('ct-menu');
  if (!m || !ctMenuBtn) return;
  const r = ctMenuBtn.getBoundingClientRect();
  if (!ctMenuBtn.isConnected || r.bottom < 0 || r.top > innerHeight) { ctCloseMenu(); return; }
  const top = r.bottom + 4 + m.offsetHeight > innerHeight ? r.top - m.offsetHeight - 4 : r.bottom + 4;
  m.style.top = `${Math.max(8, top)}px`; m.style.left = `${Math.max(8, r.right - m.offsetWidth)}px`;
}
function ctOpenMenu(btn) {
  const id = btn.dataset.menu;
  if (ctMenuFor === id) { ctCloseMenu(); return; }
  ctCloseMenu();
  const c = allClients.find(x => String(x.Id) === id);
  if (!c) return;
  const active = c.active === 'Yes', aiOff = isAiOff(c);
  const items = [
    ['open', 'briefcase', 'Open client page'],
    ['edit', 'edit', 'Edit details'],
    ['users', 'users', 'Manage users'],
    ['health', 'pulse', 'Health checks'],
    ['warec', 'chat', 'Recover WhatsApp'],
    ['ai', 'bot', aiOff ? 'Turn AI agents on' : 'Turn AI agents off'],
    ['status', active ? 'pause' : 'play', active ? 'Suspend' : 'Activate', active ? 'warn' : ''],
    ['delete', 'trash', 'Delete client', 'danger owner-only'],
  ];
  document.body.insertAdjacentHTML('beforeend', `<div id="ct-menu" class="ct-menu" role="menu">${items.map(([k, ic, label, cls = '']) =>
    `${k === 'delete' ? '<hr class="owner-only">' : ''}<button role="menuitem" data-mi="${k}" class="${cls}">${icon(ic, 15)}${escHtml(label)}</button>`).join('')}</div>`);
  const m = document.getElementById('ct-menu');
  ctMenuFor = id; ctMenuBtn = btn; ctPlaceMenu();
  const run = {
    open: () => uiGo('client', id), edit: () => openEditModal(id), users: () => openUsersModal(id), health: () => openHealthModal(id),
    warec: () => openWaRecoverModal(id),
    ai: () => toggleAiAgents(id, aiOff), status: () => toggleStatus(id, active ? 'suspend' : 'activate'), delete: () => openDeleteModal(id),
  };
  m.querySelectorAll('[data-mi]').forEach(b => b.addEventListener('click', () => { ctCloseMenu(); run[b.dataset.mi]?.(); }));
  m.querySelector('button')?.focus();
  m.addEventListener('keydown', e => {
    const list = [...m.querySelectorAll('button:not([hidden])')].filter(x => x.offsetParent), i = list.indexOf(document.activeElement);
    if (e.key === 'Escape') { ctCloseMenu(); btn.focus(); }
    if (e.key === 'ArrowDown') { e.preventDefault(); list[(i + 1) % list.length]?.focus(); }
    if (e.key === 'ArrowUp') { e.preventDefault(); list[(i - 1 + list.length) % list.length]?.focus(); }
  });
}
document.addEventListener('click', e => {
  if (!e.target.closest('#ct-menu')) ctCloseMenu();
  if (!e.target.closest('.ct-pop-wrap')) document.getElementById('ct-cols')?.classList.add('hidden');
});
window.addEventListener('scroll', ctPlaceMenu, true); // the menu follows its row; it closes once the row leaves the screen
window.addEventListener('resize', ctCloseMenu);
window.addEventListener('hashchange', ctCloseMenu);
// A new search or filter starts again at page one.
['search-input', 'cl-status', 'cl-health', 'cl-tier', 'cl-sort'].forEach(id => document.getElementById(id)?.addEventListener('input', () => { ctPage = 0; }, true));
// The Sort dropdown and the column headers are two ways to order the list: picking one clears the other.
document.getElementById('cl-sort')?.addEventListener('input', () => localStorage.removeItem(CT_KEYS.sort), true);
