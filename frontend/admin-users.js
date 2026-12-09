// Admin → Clients: 👥 Users per client (create / edit / manage logins) and the Table view.
// Loaded after admin.html's main script, so it shares its globals (allClients, adminApi, escHtml,
// showToast, PLAN_TIER_LABELS, healthChip, formatLastSeen, …). Worker: /admin/clients/users/*
// (handleAdminClientUsers in worker.js), which reuses User Management's own team rules.
//
// Passwords are never stored or shown back: the login server keeps only a hash. "Reset password"
// sets a new one (generated or typed) and shows it ONCE, for the admin to pass on.

const AU_ROLES = { '': 'No role (custom access)', admin: 'Admin', general_manager: 'General manager', sales_manager: 'Sales manager', marketing_manager: 'Marketing manager', telecaller: 'Telecaller' };
const AU_STATUS = { active: ['Active', 'badge-active'], pending: ['Invite pending', 'au-pending'], expired: ['Invite expired', 'au-expired'], deactivated: ['Deactivated', 'badge-suspended'] };
let auClientId = null, auData = null, auLogins = {};
// Admin-only notes & tags (D1, never on the client's own record), lead counts for the onboarding
// checklist, and the table's row selection for bulk actions.
let adminNotes = {}, leadCounts = {};
const auSelected = new Set();

function auTags(c) { return (adminNotes[c.Id] || {}).tags || []; }
// Same four steps as worker.js adminOnboarding.
function auOnboarding(c) {
  const lc = leadCounts[c.Id];
  const paid = ['active', 'trialing'].includes(String(c.plan_status || '').toLowerCase()) || c.billing_provider === 'manual';
  const steps = [
    { key: 'whatsapp', label: 'WhatsApp connected', done: !!c.wa_phone_id },
    { key: 'first_lead', label: 'First lead', done: lc == null ? null : lc > 0 },
    { key: 'team', label: 'Team invited', done: auUserCount(c) > 1 },
    { key: 'paid', label: 'Plan paid', done: paid },
  ];
  return { steps, done: steps.filter(x => x.done).length, total: steps.length };
}
function auSetupChip(c) {
  const o = auOnboarding(c);
  const tip = o.steps.map(x => `${x.done ? '✓' : x.done === null ? '…' : '○'} ${x.label}`).join('\n');
  const cls = o.done >= o.total ? 'au-setup done' : o.done <= 1 ? 'au-setup low' : 'au-setup';
  return `<span class="chip ${cls}" title="${escHtml(tip)}">Setup ${o.done}/${o.total}</span>`;
}
function auTagChips(c) { return auTags(c).map(t => `<span class="chip au-tag">#${escHtml(t)}</span>`).join(''); }
function auCardExtras(c) { return auSetupChip(c) + auTagChips(c); }

async function auLoadNotes() {
  try { adminNotes = (await adminApi('/admin/clients/notes')).notes || {}; } catch (e) { adminNotes = {}; }
  auFillTagFilter();
}
async function auAfterClientsLoad() {
  await auLoadNotes();
  renderClientsView();
  const ids = allClients.map(c => c.Id);
  for (let i = 0; i < ids.length; i += 100) {
    try { Object.assign(leadCounts, (await adminApi('/admin/clients/lead-counts', { method: 'POST', body: { client_ids: ids.slice(i, i + 100) } })).counts || {}); } catch (e) { break; }
    renderClientsView();
  }
}
function auFillTagFilter() {
  const sel = document.getElementById('cl-tag');
  if (!sel) return;
  const all = [...new Set(Object.values(adminNotes).flatMap(n => n.tags || []))].sort((a, b) => a.localeCompare(b));
  const cur = sel.value;
  sel.innerHTML = '<option value="">Any tag</option>' + all.map(t => `<option ${t === cur ? 'selected' : ''}>${escHtml(t)}</option>`).join('');
  sel.style.display = all.length ? '' : 'none';
}

// "Log in as client" — a 1-hour support view of their dashboard (lv-impersonate.js).
async function auImpersonate(clientId) {
  const c = allClients.find(x => x.Id == clientId) || {};
  if (!await uiConfirm(`Open ${c.client_name || 'this client'}'s dashboard as the owner (${c.authentik_email || ''})?\n\nEverything you change there is real. The session ends after 1 hour and is recorded in their history.`)) return;
  const win = window.open('about:blank', '_blank');
  try {
    const d = await adminApi('/admin/clients/impersonate', { method: 'POST', body: { client_id: Number(clientId) } });
    const url = `dashboard.html#imp=${encodeURIComponent(d.session_token)}&name=${encodeURIComponent(d.client_name || d.email)}`;
    if (win) win.location.href = url; else location.href = url;
  } catch (e) {
    if (win) win.close();
    showToast(e.message, 'error');
  }
}

function auFmtDate(ts, withTime) {
  if (!ts) return '—';
  const d = new Date(ts);
  if (isNaN(d)) return '—';
  return d.toLocaleString('en-GB', withTime ? { dateStyle: 'medium', timeStyle: 'short' } : { dateStyle: 'medium' });
}
function auSignupDate(c) { return c.CreatedAt || c.created_at || c.signup_at || null; }
function auUserCount(c) { return 1 + String(c.team_emails || '').split(',').map(s => s.trim()).filter(Boolean).length; }

// ── Modal ───────────────────────────────────────────────────────
function auEnsureModal() {
  if (document.getElementById('users-overlay')) return;
  const el = document.createElement('div');
  el.id = 'users-overlay';
  el.className = 'overlay hidden';
  el.innerHTML = `
    <div class="edit-modal" style="max-width:920px">
      <div class="edit-modal-header">
        <h2 id="users-modal-title">Users</h2>
        <button class="btn-close" id="users-modal-close" title="Close" aria-label="Close">${icon('x')}</button>
      </div>
      <div class="edit-modal-body" id="users-modal-body"></div>
    </div>`;
  document.body.appendChild(el);
  const close = () => { el.classList.add('hidden'); auClientId = null; };
  document.getElementById('users-modal-close').addEventListener('click', close);
  el.addEventListener('click', e => { if (e.target === el) close(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !el.classList.contains('hidden')) close(); });
}

async function openUsersModal(clientId) {
  const c = allClients.find(x => x.Id == clientId);
  if (!c) return;
  auEnsureModal();
  auClientId = c.Id;
  document.getElementById('users-modal-title').textContent = `${c.client_name || 'Client #' + c.Id}`;
  document.getElementById('users-modal-body').innerHTML = '<div class="empty-state" style="padding:2rem 1rem"><p>Loading users…</p></div>';
  document.getElementById('users-overlay').classList.remove('hidden');
  await auReload();
}

async function auReload() {
  const cid = auClientId;
  if (!cid) return;
  const body = document.getElementById('users-modal-body');
  try {
    const [members, logins, audit, insights] = await Promise.all([
      adminApi(`/admin/clients/users/members?client_id=${cid}`),
      adminApi(`/admin/clients/users/logins?client_id=${cid}`).catch(e => ({ logins: {}, warning: e.message })),
      adminApi(`/admin/clients/users/audit?client_id=${cid}`).catch(() => ({ entries: [] })),
      adminApi(`/admin/clients/insights?client_id=${cid}`).catch(() => null),
    ]);
    if (cid !== auClientId) return;
    auData = { ...members, audit: audit.entries || [], warning: logins.warning || null, insights };
    if (insights?.leads?.total != null) leadCounts[cid] = insights.leads.total;
    auLogins = logins.logins || {};
    auRender();
  } catch (e) {
    body.innerHTML = `<div class="empty-state" style="padding:2rem 1rem"><p>Couldn't load users: ${escHtml(e.message)}</p></div>`;
  }
}

function auLoginCell(email) {
  const l = auLogins[email];
  if (!l) return '<span class="muted small">—</span>';
  if (!l.exists) return '<span class="muted small">No login yet</span>';
  return `<span class="mono small">${escHtml(l.username)}</span>${l.active ? '' : ' <span class="badge badge-suspended">Blocked</span>'}`;
}

function auRender() {
  const c = allClients.find(x => x.Id == auClientId) || {};
  const d = auData;
  const ownerLogin = auLogins[d.owner.email] || {};
  const seats = d.seats || {};
  const seatTxt = seats.max ? `${seats.used} / ${seats.max} seats (${escHtml(seats.plan || '')})` : `${seats.used ?? d.members.length + 1} users · no seat limit`;
  const roleOpts = sel => Object.entries(AU_ROLES).map(([k, v]) => `<option value="${k}" ${k === (sel || '') ? 'selected' : ''}>${escHtml(v)}</option>`).join('');
  const st = m => { const [t, cls] = AU_STATUS[m.status] || [m.status, '']; return `<span class="badge ${cls}">${escHtml(t)}</span>`; };

  const memberRow = m => {
    const l = auLogins[m.email] || {};
    const acts = [];
    acts.push(`<button class="btn-mini" data-au="edit" data-email="${escHtml(m.email)}">${icon('edit')}Edit</button>`);
    if (m.status === 'active' || l.exists) acts.push(`<button class="btn-mini" data-au="password" data-email="${escHtml(m.email)}">${icon('key')}Reset password</button>`);
    if (m.status === 'pending' || m.status === 'expired') {
      acts.push(`<button class="btn-mini" data-au="resend" data-email="${escHtml(m.email)}">${icon('mail')}Resend invite</button>`);
      acts.push(`<button class="btn-mini" data-au="revoke" data-email="${escHtml(m.email)}">Revoke</button>`);
    }
    if (l.exists) acts.push(`<button class="btn-mini" data-au="block" data-active="${l.active ? '0' : '1'}" data-email="${escHtml(m.email)}">${l.active ? 'Block login' : ' Unblock'}</button>`);
    if (m.status === 'deactivated') acts.push(`<button class="btn-mini primary" data-au="reactivate" data-email="${escHtml(m.email)}">Reactivate</button>`);
    else acts.push(`<button class="btn-mini au-danger" data-au="deactivate" data-email="${escHtml(m.email)}">Deactivate</button>`);
    return `<tr data-row="${escHtml(m.email)}">
      <td><b>${escHtml(m.name || m.email)}</b><div class="muted small">${escHtml(m.email)}</div>${m.whatsapp ? `<div class="muted small">WhatsApp ${escHtml(m.whatsapp)}</div>` : ''}</td>
      <td>${escHtml(AU_ROLES[m.role || ''] || m.role)}</td>
      <td>${st(m)}</td>
      <td>${auLoginCell(m.email)}</td>
      <td class="small">${auFmtDate(m.invited_at)}${m.invited_by ? `<div class="muted small">by ${escHtml(m.invited_by)}</div>` : ''}</td>
      <td class="small">${m.last_login_at || l.last_login ? escHtml(formatLastSeen(m.last_login_at || l.last_login)) : '<span class="muted">Never</span>'}</td>
      <td class="au-acts">${acts.join('')}</td>
    </tr>
    <tr class="au-edit hidden" data-edit-row="${escHtml(m.email)}"><td colspan="7">
      <div class="au-inline">
        <label>Name <input data-f="name" value="${escHtml(m.name || '')}"></label>
        <label>Role <select data-f="role">${roleOpts(m.role)}</select></label>
        <button class="btn-mini primary" data-au="save" data-email="${escHtml(m.email)}">Save</button>
        <button class="btn-mini" data-au="cancel" data-email="${escHtml(m.email)}">Cancel</button>
      </div>
    </td></tr>`;
  };

  document.getElementById('users-modal-body').innerHTML = `
    ${d.warning ? `<div class="au-note warn">${escHtml(d.warning)}</div>` : ''}
    <div class="modal-section-label">Account &amp; sign-up</div>
    <div class="au-owner">
      <div><span class="kpi-label">Business</span><div><b>${escHtml(c.client_name || d.account?.name || '—')}</b> <span class="muted small mono">#${escHtml(c.Id)}</span></div><div class="muted small">${escHtml(c.industry || d.account?.industry || '')}</div></div>
      <div><span class="kpi-label">Owner (signed up with)</span><div><b>${escHtml(d.owner.email || '—')}</b></div><div class="small">${auLoginCell(d.owner.email)}</div></div>
      <div><span class="kpi-label">Signed up</span><div>${auFmtDate(ownerLogin.date_joined || auSignupDate(c), true)}</div></div>
      <div><span class="kpi-label">Last sign-in</span><div>${auFmtDate(d.owner.last_login_at || ownerLogin.last_login, true)}</div></div>
      <div><span class="kpi-label">Phone / WhatsApp</span><div>${escHtml(d.owner.whatsapp || c.phone || c.whatsapp_number || '—')}</div></div>
      <div><span class="kpi-label">Seats</span><div>${seatTxt}</div></div>
    </div>
    <div class="au-owner-acts">
      <button class="btn-mini primary" data-au="impersonate" data-email="${escHtml(d.owner.email)}" title="Open their dashboard as the owner for 1 hour">${icon('login')}Log in as client</button>
      <button class="btn-mini" data-au="password" data-email="${escHtml(d.owner.email)}">${icon('key')}Reset owner password</button>
      <button class="btn-mini" data-au="link" data-email="${escHtml(d.owner.email)}">${icon('mail')}Send reset link</button>
      ${ownerLogin.exists ? `<button class="btn-mini" data-au="block" data-active="${ownerLogin.active ? '0' : '1'}" data-email="${escHtml(d.owner.email)}">${ownerLogin.active ? 'Block owner login' : 'Unblock owner login'}</button>` : ''}
    </div>
    <div id="au-secret"></div>
    ${auInsightsHtml(c, d.insights)}
    <div class="modal-section-label">Notes &amp; tags <span class="muted small" style="text-transform:none;letter-spacing:0">— only Leadvyne admins see these</span></div>
    <div class="au-notes">
      <input id="au-tags" placeholder="Tags, comma separated — e.g. VIP, Renewal due" value="${escHtml(auTags(c).join(', '))}">
      <textarea id="au-notes" rows="3" placeholder="Notes for the team: who to talk to, promises made, renewal dates…">${escHtml((adminNotes[c.Id] || {}).notes || '')}</textarea>
      <div><button class="btn-mini primary" id="au-notes-save">Save notes</button>
      <span class="muted small">${(adminNotes[c.Id] || {}).updated_at ? 'Last saved ' + escHtml(auFmtDate(adminNotes[c.Id].updated_at, true)) : ''}</span></div>
    </div>

    <div class="modal-section-label" style="display:flex;justify-content:space-between;align-items:center">
      <span>Team users (${d.members.length})</span>
      <button class="btn-mini primary" id="au-new-toggle">＋ Create user</button>
    </div>
    <div id="au-new" class="au-new hidden">
      <div class="modal-form-row">
        <div class="modal-form-group"><label>Full name</label><input id="au-new-name" placeholder="e.g. Sara Khan"></div>
        <div class="modal-form-group"><label>Email *</label><input id="au-new-email" type="email" placeholder="sara@company.com"></div>
      </div>
      <div class="modal-form-row">
        <div class="modal-form-group"><label>Role</label><select id="au-new-role">${roleOpts('telecaller')}</select></div>
        <div class="modal-form-group"><label>How do they get in?</label>
          <select id="au-new-mode">
            <option value="generate">Generate a password (shown once to you)</option>
            <option value="password">I'll type the password</option>
            <option value="invite">Email them an invite link (they choose a password)</option>
          </select></div>
      </div>
      <label class="small" id="au-new-welcome-wrap" style="display:block;margin-bottom:.75rem"><input type="checkbox" id="au-new-welcome" checked> Email them a welcome message with the sign-in link (the password is never emailed)</label>
      <div class="modal-form-group hidden" id="au-new-pw-wrap"><label>Password (min 8 characters)</label><input id="au-new-pw" type="text" autocomplete="new-password"></div>
      <button class="btn-mini primary" id="au-new-save">Create user</button>
      <span class="muted small" id="au-new-msg"></span>
    </div>
    ${d.members.length ? `<div class="table-wrap"><table class="billing-table au-table">
      <thead><tr><th>User</th><th>Role</th><th>Status</th><th>Login</th><th>Added</th><th>Last sign-in</th><th>Actions</th></tr></thead>
      <tbody>${d.members.map(memberRow).join('')}</tbody></table></div>`
      : '<div class="empty-state" style="padding:1.25rem"><p>No team users yet — only the owner can sign in.</p></div>'}

    ${d.audit.length ? `<div class="modal-section-label">Recent changes</div>
      <div class="au-audit">${d.audit.slice(0, 15).map(a => `<div><span class="muted small">${escHtml(auFmtDate(a.created_at, true))}</span> · ${escHtml(a.text)} <span class="muted small">(${escHtml(a.actor === 'leadvyne-admin' ? 'Leadvyne admin' : a.actor || '')})</span></div>`).join('')}</div>` : ''}`;
  auWire();
}

function auInsightsHtml(c, ins) {
  if (ins && !ins.leads) ins = null;
  const o = ins?.onboarding || auOnboarding(c);
  const n = v => v == null ? '—' : Number(v).toLocaleString();
  const steps = o.steps.map(x => `<div class="au-step ${x.done ? 'ok' : x.done === null ? '' : 'todo'}">${x.done ? CHECK_ICON.ok : x.done === null ? CHECK_ICON.off : CHECK_ICON.warn} ${escHtml(x.label)}</div>`).join('');
  const inactive = ins?.users?.inactive || [];
  return `
    <div class="modal-section-label">Setup checklist — ${o.done}/${o.total} done</div>
    <div class="au-steps">${steps}</div>
    <div class="modal-section-label">Activity this month</div>
    ${ins ? `<div class="au-kpis">
      <div class="kpi"><div class="kpi-label">Leads this month</div><div class="kpi-value">${n(ins.leads.this_month)}</div><div class="kpi-note">${n(ins.leads.total)} all time</div></div>
      <div class="kpi"><div class="kpi-label">Bot messages</div><div class="kpi-value">${n(ins.messages.this_month)}</div><div class="kpi-note">${n(ins.messages.errors_this_month)} errors</div></div>
      <div class="kpi"><div class="kpi-label">Users active (7 days)</div><div class="kpi-value">${n(ins.users.active_7d)} / ${n(ins.users.total)}</div></div>
      <div class="kpi ${inactive.length ? 'warn' : ''}"><div class="kpi-label">Not signing in (14+ days)</div><div class="kpi-value">${inactive.length}</div></div>
    </div>
    ${inactive.length ? `<div class="muted small" style="margin:-.25rem 0 .75rem">Inactive: ${inactive.map(u => `${escHtml(u.name || u.email)} <span class="mono">(${u.last_login_at ? 'last ' + escHtml(formatLastSeen(u.last_login_at)) : 'never signed in'})</span>`).join(' · ')}</div>` : ''}`
    : '<div class="muted small" style="margin-bottom:.75rem">Activity could not be loaded.</div>'}`;
}

async function auSaveNotes() {
  const btn = document.getElementById('au-notes-save');
  btn.disabled = true;
  try {
    const d = await adminApi('/admin/clients/notes', { method: 'POST', body: { client_id: Number(auClientId), notes: document.getElementById('au-notes').value, tags: document.getElementById('au-tags').value.split(',') } });
    adminNotes[auClientId] = { notes: d.notes, tags: d.tags, updated_at: d.updated_at };
    document.getElementById('au-tags').value = d.tags.join(', ');
    auFillTagFilter();
    renderClientsView();
    showToast('Notes saved', 'success');
  } catch (e) { showToast(e.message, 'error'); }
  btn.disabled = false;
}

function auShowSecret({ title, email, password, link }) {
  const box = document.getElementById('au-secret');
  const val = password || link;
  const shareTxt = password
    ? `Your Leadvyne login\nEmail: ${email}\nPassword: ${password}\nSign in: ${location.origin}/dashboard.html\nPlease change it after signing in.`
    : `Set your Leadvyne password here: ${link}`;
  box.innerHTML = `<div class="au-note ok">
    <b>${escHtml(title)}</b> — ${escHtml(email)}
    <div class="au-secret-row"><code id="au-secret-val">${escHtml(val)}</code>
      <button class="btn-mini" id="au-copy">${icon('copy')}Copy</button>
      <button class="btn-mini" id="au-copy-msg">${icon('copy')}Copy message</button>
      <a class="btn-mini" target="_blank" rel="noopener" href="https://wa.me/?text=${encodeURIComponent(shareTxt)}">${icon('chat')}WhatsApp</a></div>
    <div class="muted small">${password ? 'Shown only now — it is not stored anywhere readable. Reset again if it gets lost.' : 'Single-use link.'}</div>
  </div>`;
  document.getElementById('au-copy').onclick = () => copyText(val);
  document.getElementById('au-copy-msg').onclick = () => copyText(shareTxt);
  box.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

async function auAct(action, body, okMsg) {
  const d = await adminApi(`/admin/clients/users/${action}`, { method: 'POST', body: { client_id: Number(auClientId), ...body } });
  if (okMsg) showToast(okMsg, 'success');
  return d;
}

function auWire() {
  const root = document.getElementById('users-modal-body');
  const mode = document.getElementById('au-new-mode');
  document.getElementById('au-new-toggle').onclick = () => document.getElementById('au-new').classList.toggle('hidden');
  mode.onchange = () => {
    document.getElementById('au-new-pw-wrap').classList.toggle('hidden', mode.value !== 'password');
    document.getElementById('au-new-welcome-wrap').classList.toggle('hidden', mode.value === 'invite');
  };
  document.getElementById('au-notes-save').onclick = auSaveNotes;
  document.getElementById('au-new-save').onclick = auCreate;

  root.querySelectorAll('[data-au]').forEach(b => b.addEventListener('click', async () => {
    const email = b.dataset.email, act = b.dataset.au;
    const editRow = root.querySelector(`[data-edit-row="${CSS.escape(email)}"]`);
    try {
      if (act === 'edit' || act === 'cancel') { editRow?.classList.toggle('hidden', act === 'cancel'); return; }
      if (act === 'impersonate') { await auImpersonate(auClientId); return; }
      b.disabled = true;
      if (act === 'save') {
        const name = editRow.querySelector('[data-f="name"]').value.trim();
        const role = editRow.querySelector('[data-f="role"]').value;
        await auAct('update', { email, name, role: role || null }, 'User updated');
      } else if (act === 'password') {
        const typed = await uiPrompt(`New password for ${email}\n\nLeave empty to generate a strong one (shown once).`, { title: 'Reset password', okLabel: 'Set password' });
        if (typed === null) { b.disabled = false; return; }
        if (typed && typed.length < 8) { showToast('Password must be at least 8 characters', 'error'); b.disabled = false; return; }
        const r = await auAct('set-password', typed ? { email, password: typed } : { email, generate: true }, 'Password reset');
        await auReload();
        auShowSecret({ title: 'New password set', email, password: r.password || typed });
        return;
      } else if (act === 'link') {
        const r = await auAct('reset-link', { email, send_email: await uiConfirm(`Also email the reset link to ${email}?`) });
        await auReload();
        auShowSecret({ title: r.emailSent ? 'Reset link created and emailed' : 'Reset link created', email, link: r.link });
        return;
      } else if (act === 'block') {
        const on = b.dataset.active === '1';
        if (!on && !await uiConfirm(`Block ${email} from signing in? Their data and team access stay; you can unblock any time.`, { title: 'Block sign-in', okLabel: 'Block', danger: true })) { b.disabled = false; return; }
        await auAct('login-active', { email, active: on }, on ? 'Login unblocked' : 'Login blocked');
      } else if (act === 'deactivate') {
        if (!await uiConfirm(`Deactivate ${email}? They lose access to this account now; their name, role and access are kept so you can reactivate them.`, { title: 'Deactivate user', okLabel: 'Deactivate', danger: true })) { b.disabled = false; return; }
        await auAct('deactivate', { email }, 'User deactivated');
      } else if (act === 'reactivate') {
        await auAct('reactivate', { email }, 'User reactivated');
      } else if (act === 'resend') {
        const r = await auAct('resend', { email }, 'Invite resent');
        await auReload();
        if (r.inviteLink) auShowSecret({ title: r.inviteEmailSent ? 'Invite emailed' : 'Invite link', email, link: r.inviteLink });
        return;
      } else if (act === 'revoke') {
        if (!await uiConfirm(`Cancel the invite for ${email}?`)) { b.disabled = false; return; }
        await auAct('revoke', { email }, 'Invite revoked');
      }
      await auReload();
      auRefreshClient();
    } catch (e) {
      showToast(e.message, 'error');
      b.disabled = false;
    }
  }));
}

async function auCreate() {
  const btn = document.getElementById('au-new-save'), msg = document.getElementById('au-new-msg');
  const name = document.getElementById('au-new-name').value.trim();
  const email = document.getElementById('au-new-email').value.trim().toLowerCase();
  const role = document.getElementById('au-new-role').value;
  const mode = document.getElementById('au-new-mode').value;
  const typed = document.getElementById('au-new-pw').value;
  if (!/^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/.test(email)) { msg.textContent = 'Enter a valid email.'; return; }
  if (mode === 'password' && typed.length < 8) { msg.textContent = 'Password must be at least 8 characters.'; return; }
  btn.disabled = true; msg.textContent = 'Creating…';
  try {
    let secret = null;
    if (mode === 'invite') {
      const r = await auAct('invite', { name, email, role: role || undefined });
      secret = r.inviteLink ? { title: r.inviteEmailSent ? 'Invite emailed' : 'Invite link — send it to them', email, link: r.inviteLink } : null;
    } else {
      // A generated password is made in the browser and set directly, so it can be shown once here.
      const password = mode === 'password' ? typed : auGenPassword();
      const send_welcome = document.getElementById('au-new-welcome').checked;
      const r = await auAct('create', { name, email, password, send_welcome });
      if (send_welcome && r.welcomeEmailSent === false) showToast('User created, but the welcome email could not be sent', 'error');
      if (r.alreadyHasLogin) showToast('They already had a Leadvyne login — added to the team with their existing password', 'success');
      else secret = { title: 'User created — their login', email, password };
    }
    if (role) await auAct('update', { email, role }).catch(e => showToast('Created, but the role was not saved: ' + e.message, 'error'));
    showToast('User created', 'success');
    await auReload(); // re-renders, so the form closes and clears
    auRefreshClient();
    if (secret) auShowSecret(secret);
  } catch (e) {
    msg.textContent = e.message;
    btn.disabled = false;
  }
}

function auGenPassword() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return Array.from(bytes, b => chars[b % chars.length]).join('').replace(/(.{4})(?!$)/g, '$1-');
}

// Keep the card / table user count in step after a change (team_emails lives on the client row).
async function auRefreshClient() {
  const cid = auClientId;
  try {
    const d = await adminApi(`/admin/clients/users/members?client_id=${cid}`);
    const c = allClients.find(x => x.Id == cid);
    if (c) { c.team_emails = d.members.filter(m => m.status !== 'deactivated').map(m => m.email).join(','); renderClientsView(); }
  } catch (e) {}
}

// ── Table view (Cards ⇄ Table) ──────────────────────────────────
function clientsViewMode() { return localStorage.getItem('admin_clients_view') || 'cards'; }
function setClientsViewMode(v) {
  localStorage.setItem('admin_clients_view', v);
  document.querySelectorAll('#cl-view [data-view]').forEach(b => b.classList.toggle('on', b.dataset.view === v));
  renderClientsView();
}
function renderClientsTable(clients) {
  const rows = clients.map(c => {
    const active = c.active === 'Yes';
    const plan = c.plan_tier && PLAN_TIER_LABELS[c.plan_tier] ? PLAN_TIER_LABELS[c.plan_tier] : 'Legacy';
    const gateway = c.billing_provider || (c.razorpay_subscription_id ? 'razorpay' : (c.stripe_subscription_id ? 'stripe' : ''));
    const rowCls = !active ? 'row-bad' : clientHealth(c) === 'fail' ? 'row-bad' : clientHealth(c) === 'warn' ? 'row-warn' : '';
    return `<tr class="${rowCls}" id="row-${c.Id}">
      <td><input type="checkbox" class="au-sel" data-sel="${c.Id}" ${auSelected.has(String(c.Id)) ? 'checked' : ''} aria-label="Select ${escHtml(c.client_name || '')}"></td>
      <td><span class="health-dot ${healthDotClass(c)}" style="display:inline-block;margin:0 .4rem 0 0"></span>
        <span class="au-avatar">${escHtml((c.client_name || '?').trim().slice(0, 2).toUpperCase())}</span>
        <b>${escHtml(c.client_name || 'Unnamed')}</b> <span class="muted small mono">#${c.Id}</span>
        <div class="muted small" style="margin-left:3.1rem">${escHtml(c.industry || '')} ${auTagChips(c)}</div></td>
      <td class="small">${escHtml(c.authentik_email || '—')}${c.phone ? `<div class="muted small">${escHtml(c.phone)}</div>` : ''}</td>
      <td class="small">${auFmtDate(auSignupDate(c))}</td>
      <td><button class="btn-mini" data-users="${c.Id}" title="Manage users">${icon('users')}${auUserCount(c)}</button></td>
      <td>${auSetupChip(c)}</td>
      <td><span class="chip plan-chip ${plan === 'Legacy' ? 'legacy' : ''}">${escHtml(plan)}</span></td>
      <td>${gateway ? statusBadge(c.plan_status) : '<span class="muted small">—</span>'}</td>
      <td class="small">${escHtml(formatLastSeen(c.last_seen))}</td>
      <td>${healthChip(c)}</td>
      <td>${active ? '<span class="badge badge-active">Active</span>' : '<span class="badge badge-suspended">Suspended</span>'}</td>
      <td class="au-acts">
        <button class="btn-mini" data-imp="${c.Id}" title="Log in as client (support view)" aria-label="Log in as client">${icon('login')}</button>
        <button class="btn-mini" data-id="${c.Id}" data-tedit="${c.Id}" title="Edit" aria-label="Edit">${icon('edit')}</button>
        <button class="btn-mini" data-health="${c.Id}" title="Health" aria-label="Health">${icon('pulse')}</button>
        <button class="btn-mini" data-delete="${c.Id}" title="Delete" aria-label="Delete">${icon('trash')}</button>
      </td>
    </tr>`;
  }).join('');
  const visibleIds = clients.map(c => String(c.Id));
  [...auSelected].forEach(id => { if (!visibleIds.includes(id)) auSelected.delete(id); });
  const allOn = clients.length && visibleIds.every(id => auSelected.has(id));
  grid.innerHTML = `${auBulkBarHtml()}<div class="table-wrap" style="grid-column:1/-1"><table class="billing-table au-clients-table">
    <thead><tr><th><input type="checkbox" id="au-sel-all" ${allOn ? 'checked' : ''} aria-label="Select all"></th><th>Client</th><th>Owner email</th><th>Signed up</th><th>Users</th><th>Setup</th><th>Plan</th><th>Billing</th><th>Last seen</th><th>Health</th><th>Status</th><th>Actions</th></tr></thead>
    <tbody>${rows}</tbody></table></div>`;
  grid.querySelectorAll('[data-tedit]').forEach(b => b.addEventListener('click', () => openEditModal(b.dataset.tedit)));
  grid.querySelectorAll('[data-health]').forEach(b => b.addEventListener('click', () => openHealthModal(b.dataset.health)));
  grid.querySelectorAll('[data-delete]').forEach(b => b.addEventListener('click', () => openDeleteModal(b.dataset.delete)));
  grid.querySelectorAll('[data-users]').forEach(b => b.addEventListener('click', () => openUsersModal(b.dataset.users)));
  grid.querySelectorAll('[data-imp]').forEach(b => b.addEventListener('click', () => auImpersonate(b.dataset.imp)));
  grid.querySelectorAll('[data-sel]').forEach(b => b.addEventListener('change', () => { b.checked ? auSelected.add(b.dataset.sel) : auSelected.delete(b.dataset.sel); renderClientsView(); }));
  document.getElementById('au-sel-all').addEventListener('change', e => { visibleIds.forEach(id => e.target.checked ? auSelected.add(id) : auSelected.delete(id)); renderClientsView(); });
  auWireBulkBar();
}

// ── Bulk actions + CSV ──────────────────────────────────────────
function auBulkBarHtml() {
  if (!auSelected.size) return '';
  return `<div class="au-bulk" id="au-bulk" style="grid-column:1/-1">
    <b>${auSelected.size} selected</b>
    <button class="btn-mini" data-bulk="suspend">${icon('pause')}Suspend</button>
    <button class="btn-mini" data-bulk="activate">${icon('play')}Activate</button>
    <button class="btn-mini" data-bulk="ai_off">${icon('bot')}AI off</button>
    <button class="btn-mini" data-bulk="ai_on">${icon('bot')}AI on</button>
    <button class="btn-mini" data-bulk="extend">${icon('clock')}Extend AI free period</button>
    <button class="btn-mini" data-bulk="health">${icon('pulse')}Run health checks</button>
    <button class="btn-mini" data-bulk="tag">${icon('tag')}Add tag</button>
    <button class="btn-mini" data-bulk="untag">Remove tag</button>
    <button class="btn-mini" data-bulk="csv">${icon('download')}Export CSV</button>
    <button class="btn-mini" data-bulk="clear">Clear</button>
  </div>`;
}
function auSelectedClients() { return allClients.filter(c => auSelected.has(String(c.Id))); }
function auWireBulkBar() {
  document.querySelectorAll('#au-bulk [data-bulk]').forEach(b => b.addEventListener('click', () => auBulk(b.dataset.bulk, b)));
}
async function auBulk(kind, btn) {
  const list = auSelectedClients();
  if (!list.length) return;
  if (kind === 'clear') { auSelected.clear(); renderClientsView(); return; }
  if (kind === 'csv') { auExportCsv(list); return; }
  const bar = document.getElementById('au-bulk');
  const lock = on => bar && bar.querySelectorAll('button').forEach(x => x.disabled = on);
  try {
    if (kind === 'suspend' || kind === 'activate') {
      const val = kind === 'suspend' ? 'No' : 'Yes';
      if (!await uiConfirm(`${kind === 'suspend' ? 'Suspend' : 'Activate'} ${list.length} client(s)?${kind === 'suspend' ? ' They will not be able to use Leadvyne until activated again.' : ''}`, { title: kind === 'suspend' ? 'Suspend clients' : 'Activate clients', okLabel: kind === 'suspend' ? 'Suspend' : 'Activate', danger: kind === 'suspend' })) return;
      lock(true);
      const cfg = getConfig();
      let ok = 0, bad = 0;
      for (const c of list) {
        btn.textContent = `Working… ${ok + bad + 1}/${list.length}`;
        try { await apiPatch(`${cfg.base}/api/v2/tables/${cfg.clients}/records`, cfg.token, { Id: c.Id, active: val }); c.active = val; ok++; } catch (e) { bad++; }
      }
      showToast(`${ok} client(s) ${kind === 'suspend' ? 'suspended' : 'activated'}${bad ? `, ${bad} failed` : ''}`, bad ? 'error' : 'success');
    } else if (kind === 'ai_off' || kind === 'ai_on' || kind === 'extend') {
      // Same /admin/ai-reply actions as the Edit window, one client at a time.
      let days = 0;
      if (kind === 'extend') {
        const v = await uiPrompt(`Extend the AI free period of ${list.length} client(s) by how many days? (7, 15 or 30)`, { title: 'Extend AI free period', value: '7', okLabel: 'Extend' });
        days = Number(v);
        if (![7, 15, 30].includes(days)) { if (v != null) showToast('Choose 7, 15 or 30 days', 'error'); return; }
      } else if (!await uiConfirm(`Turn AI agents ${kind === 'ai_off' ? 'OFF' : 'ON'} for ${list.length} client(s)?${kind === 'ai_off' ? ' Messages still reach their CRM; only AI replies stop.' : ''}`, { title: kind === 'ai_off' ? 'AI agents off' : 'AI agents on', okLabel: kind === 'ai_off' ? 'Turn off' : 'Turn on', danger: kind === 'ai_off' })) return;
      lock(true);
      let ok = 0, bad = 0;
      for (const c of list) {
        btn.textContent = `Working… ${ok + bad + 1}/${list.length}`;
        try {
          const d = await adminApi('/admin/ai-reply', { method: 'POST', body: { client_id: Number(c.Id), action: kind === 'extend' ? 'extend' : kind === 'ai_off' ? 'disable' : 'enable', ...(days ? { days } : {}), reason: 'Admin → Clients bulk action' } });
          aiOverview[c.Id] = { ...(aiOverview[c.Id] || {}), status: d.status, policy: d.policy, free_until: d.free_until, admin_enabled: d.admin_enabled };
          ok++;
        } catch (e) { bad++; }
      }
      showToast(`${ok} client(s) updated${bad ? `, ${bad} failed` : ''}`, bad ? 'error' : 'success');
    } else if (kind === 'health') {
      if (!await uiConfirm(`Run health checks for ${list.length} client(s)?`)) return;
      lock(true);
      let done = 0, bad = 0;
      for (const c of list) { btn.textContent = `Running… ${++done}/${list.length}`; try { await runClientHealth(c.Id, false); } catch (e) { bad++; } }
      showToast(`Health checks done${bad ? ` (${bad} failed)` : ''}`, bad ? 'error' : 'success');
    } else if (kind === 'tag' || kind === 'untag') {
      const tag = await uiPrompt(kind === 'tag' ? `Tag to add to ${list.length} client(s):` : `Tag to remove from ${list.length} client(s):`, { title: kind === 'tag' ? 'Add tag' : 'Remove tag' });
      if (!tag || !tag.trim()) return;
      lock(true);
      await adminApi('/admin/clients/notes', { method: 'POST', body: { client_ids: list.map(c => Number(c.Id)), [kind === 'tag' ? 'add_tag' : 'remove_tag']: tag.trim() } });
      await auLoadNotes();
      showToast(kind === 'tag' ? 'Tag added' : 'Tag removed', 'success');
    }
  } catch (e) { showToast(e.message, 'error'); }
  renderClientsView();
}
function auCsvCell(v) { const s = String(v ?? ''); return /[",\n\r]/.test(s) || /^[=+\-@]/.test(s) ? `"${(/^[=+\-@]/.test(s) ? "'" : '') + s.replace(/"/g, '""')}"` : s; }
function auExportCsv(list) {
  const head = ['Id', 'Client', 'Owner email', 'Phone', 'Industry', 'Signed up', 'Users', 'Setup', 'Leads', 'Plan', 'Billing status', 'Last seen', 'Health', 'Status', 'Tags', 'Notes'];
  const rows = list.map(c => {
    const o = auOnboarding(c);
    return [c.Id, c.client_name, c.authentik_email, c.phone, c.industry, auSignupDate(c) ? new Date(auSignupDate(c)).toISOString().slice(0, 10) : '',
      auUserCount(c), `${o.done}/${o.total}`, leadCounts[c.Id] ?? '', c.plan_tier && PLAN_TIER_LABELS[c.plan_tier] ? PLAN_TIER_LABELS[c.plan_tier] : 'Legacy',
      c.plan_status, c.last_seen ? new Date(c.last_seen).toISOString() : '', clientHealth(c), c.active === 'Yes' ? 'Active' : 'Suspended',
      auTags(c).join('; '), (adminNotes[c.Id] || {}).notes || ''];
  });
  const csv = '\ufeff' + [head, ...rows].map(r => r.map(auCsvCell).join(',')).join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  a.download = `leadvyne-clients-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  showToast(`Exported ${list.length} client(s)`, 'success');
}

(function auBoot() {
  const st = document.createElement('style');
  st.textContent = `
    #users-overlay .hidden{display:none}
    .au-pending{background:#fef9c3;color:#854d0e}.au-expired{background:#ffedd5;color:#9a3412}
    .au-owner{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:.75rem;background:var(--bg);border-radius:var(--r);padding:.875rem 1rem;margin-bottom:.6rem;font-size:.85rem}
    .au-owner .kpi-label{display:block;margin-bottom:.15rem}
    .au-owner-acts{margin-bottom:.75rem}
    .au-new{background:var(--accent-soft);border-radius:var(--r);padding:.875rem 1rem;margin-bottom:.75rem}
    .au-table td{font-size:.8125rem;padding:.6rem .75rem}.au-acts{white-space:nowrap}.au-acts .btn-mini{margin:.1rem .15rem}
    .au-inline{display:flex;gap:.75rem;align-items:flex-end;flex-wrap:wrap}.au-inline label{font-size:.75rem;font-weight:600;display:flex;flex-direction:column;gap:.2rem}
    .au-inline input,.au-inline select{padding:.35rem .5rem;border:1.5px solid var(--line-strong);border-radius:8px;font:inherit}
    .au-danger{color:#991b1b}.au-danger:hover{border-color:#fca5a5;color:#991b1b}
    .au-note{border-radius:var(--r);padding:.75rem 1rem;margin:.5rem 0 .75rem;font-size:.85rem}
    .au-note.ok{background:#dcfce7;border:1.5px solid #86efac}.au-note.warn{background:var(--warn-soft);border:1.5px solid #e0a96d}
    .au-secret-row{display:flex;gap:.4rem;align-items:center;flex-wrap:wrap;margin:.4rem 0}
    .au-secret-row code{font-family:var(--mono);background:#fff;padding:.35rem .6rem;border-radius:6px;border:1px solid var(--line);word-break:break-all;user-select:all}
    a.btn-mini{text-decoration:none;display:inline-block}
    .au-audit{font-size:.8rem;display:flex;flex-direction:column;gap:.3rem}
    .au-clients-table{min-width:1100px}.au-clients-table td{font-size:.8125rem;padding:.6rem .75rem}
    .au-clients-table .chip,.au-clients-table .btn-mini,.au-clients-table th{white-space:nowrap}
    .au-clients-table tr.row-bad td{background:#fff5f5}.au-clients-table tr.row-warn td{background:#fffbeb}
    .au-clients-table tbody tr:hover td{background:var(--accent-soft)}
    .au-avatar{display:inline-flex;align-items:center;justify-content:center;width:1.9rem;height:1.9rem;border-radius:50%;background:var(--accent-soft);color:var(--accent-ink);font-size:.65rem;font-weight:700;margin-right:.4rem;vertical-align:middle}
    .au-setup{background:#fef9c3;color:#854d0e}.au-setup.done{background:#dcfce7;color:#166534}.au-setup.low{background:#fee2e2;color:#991b1b}
    .au-tag{background:#e0e7ff;color:#3730a3;margin-left:.2rem}
    .au-steps{display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:.5rem;margin-bottom:.75rem}
    .au-step{border:1.5px solid var(--line);border-radius:8px;padding:.5rem .7rem;font-size:.82rem;background:#fff}.au-step.ok{border-color:#86efac;background:#f0fdf4}.au-step.todo{border-style:dashed}
    .au-kpis{display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:.6rem;margin-bottom:.75rem}
    .au-notes{display:flex;flex-direction:column;gap:.5rem;margin-bottom:.75rem}
    .au-notes input,.au-notes textarea{width:100%;padding:.5rem .7rem;border:1.5px solid var(--line-strong);border-radius:8px;font:inherit;font-size:.85rem}
    .au-bulk{display:flex;gap:.4rem;align-items:center;flex-wrap:wrap;background:var(--accent-soft);border:1.5px solid var(--accent);border-radius:var(--r);padding:.5rem .75rem;margin-bottom:.6rem;position:sticky;top:0;z-index:5}
    #cl-view{display:inline-flex;border:1.5px solid var(--line-strong);border-radius:8px;overflow:hidden;margin-right:.35rem}
    #cl-view button{border:none;background:#fff;padding:.35rem .7rem;font-size:.75rem;font-weight:600;cursor:pointer}
    #cl-view button.on{background:var(--accent);color:#fff}`;
  document.head.appendChild(st);
  const reload = document.getElementById('cl-reload');
  if (reload && !document.getElementById('cl-view')) {
    const v = document.createElement('span');
    v.id = 'cl-view';
    v.innerHTML = `<button data-view="cards">${icon('grid')}Cards</button><button data-view="table">${icon('table')}Table</button>`;
    reload.parentNode.insertBefore(v, reload);
    v.querySelectorAll('[data-view]').forEach(b => b.addEventListener('click', () => setClientsViewMode(b.dataset.view)));
    v.querySelectorAll('[data-view]').forEach(b => b.classList.toggle('on', b.dataset.view === clientsViewMode()));
    const tag = document.createElement('select');
    tag.id = 'cl-tag'; tag.style.display = 'none';
    tag.addEventListener('input', renderClientsView);
    document.getElementById('cl-sort').after(tag);
    const exp = document.createElement('button');
    exp.className = 'btn-mini'; exp.id = 'cl-export'; exp.innerHTML = icon('download') + 'Export CSV';
    exp.title = 'Download the clients shown (all filters applied) as a spreadsheet';
    exp.addEventListener('click', () => auExportCsv(filteredClients()));
    reload.after(exp);
  }
})();
