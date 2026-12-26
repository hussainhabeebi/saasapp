/* 📋 Forms — the Forms screen of ecom.html. Build a form, share its link on WhatsApp, read the
   answers. Uses ecom.html's own globals: WORKER_BASE, clientId, orderAuthHeaders, esc, escAttr, ago,
   isEmbedded. Worker: ecom-forms.js; the page customers fill in: form.html.
   Bump ?v= on its <script> tag in ecom.html when changing this file. */
(function () {
  'use strict';
  const TYPES = [['text', 'Short text'], ['long', 'Long text'], ['phone', 'Phone number'], ['email', 'Email'], ['number', 'Number'], ['date', 'Date'], ['select', 'Choose from a list']];
  const MAPS = [['', 'An answer only'], ['name', 'Customer name'], ['phone', 'Customer phone'], ['email', 'Customer email'], ['address', 'Delivery address'], ['items', 'What they are ordering'], ['notes', 'Order notes']];
  const q = (label, type, map, required, options) => ({ label, type, map: map || '', required: !!required, options: options || [] });
  const STARTERS = {
    order: { title: 'Order details', intro: 'Please fill in your order details.', make_order: true, fields: [q('Your name', 'text', 'name', true), q('WhatsApp number', 'phone', 'phone', true), q('What would you like to order?', 'long', 'items', true), q('Delivery address', 'long', 'address', true), q('Anything else we should know?', 'long', 'notes')] },
    customer: { title: 'Customer details', intro: '', make_order: false, fields: [q('Your name', 'text', 'name', true), q('WhatsApp number', 'phone', 'phone', true), q('Email', 'email', 'email')] },
    blank: { title: '', intro: '', make_order: false, fields: [q('WhatsApp number', 'phone', 'phone', true)] },
  };
  const root = () => document.getElementById('tabForms');
  const $ = s => root().querySelector(s);
  let forms = null, canEdit = false, answers = null, answersFor = 0, edit = null, error = '';

  async function api(path, method, body) {
    const r = await fetch(WORKER_BASE + path, { method: method || 'GET', headers: orderAuthHeaders(), body: body ? JSON.stringify({ client_id: clientId, ...body }) : undefined });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || 'HTTP ' + r.status);
    return d;
  }
  async function open() { if (!edit) { if (!forms) render(); await load(); } }
  async function load() {
    try { const d = await api('/ecom/forms?client_id=' + encodeURIComponent(clientId)); forms = d.forms || []; canEdit = !!d.can_edit; error = ''; }
    catch (e) { error = e.message; }
    if (!edit) render();
    loadAnswers();
  }
  async function loadAnswers() {
    try { answers = (await api(`/ecom/forms/submissions?client_id=${encodeURIComponent(clientId)}${answersFor ? '&form_id=' + answersFor : ''}`)).list || []; }
    catch (e) { answers = e.message; }
    if (!edit) renderAnswers();
  }

  function render() {
    if (edit) return renderEditor();
    const rows = (forms || []).map(f => `<tr>
      <td><b>${esc(f.title)}</b><div style="font-size:12px;color:var(--muted)">${f.fields.length} question${f.fields.length === 1 ? '' : 's'}${f.make_order ? ' · creates a draft order' : ''}</div></td>
      <td><span class="badge ${f.active ? 'shipped' : 'cancelled'}">${f.active ? 'Open' : 'Closed'}</span></td>
      ${canEdit ? `<td>${f.answers}${f.last_at ? `<div style="font-size:11px;color:var(--muted)">last ${esc(ago(f.last_at))}</div>` : ''}</td>` : ''}
      <td><div class="row-actions">
        <button class="save-btn sec" data-act="copy" data-id="${f.id}">🔗 Copy link</button>
        <button class="save-btn sec" data-act="wa" data-id="${f.id}">📲 WhatsApp</button>
        <button class="icon-btn" data-act="view" data-id="${f.id}" title="See the form as a customer" aria-label="See the form as a customer">👁</button>
        ${canEdit ? `<button class="icon-btn" data-act="edit" data-id="${f.id}" title="Edit form" aria-label="Edit form">✏️</button><button class="icon-btn danger" data-act="del" data-id="${f.id}" title="Delete form" aria-label="Delete form">🗑</button>` : ''}
      </div></td></tr>`).join('');
    const cols = canEdit ? 4 : 3;
    root().innerHTML = `
      <div class="card" style="margin-bottom:16px">
        <div class="card-title-row"><div class="card-title">📋 Forms</div>
          ${canEdit ? `<div class="card-actions"><button class="save-btn" data-act="new" data-kind="order">＋ Order form</button><button class="save-btn sec" data-act="new" data-kind="customer">＋ Customer details</button><button class="save-btn sec" data-act="new" data-kind="blank">＋ Blank</button></div>` : ''}</div>
        <div class="s-hint" style="margin:-4px 0 10px">Send a form to a customer and they fill in what you need. The answer is saved on their lead (a new customer becomes a lead), and an order form also adds a draft to Predicted orders for you to confirm.</div>
        <div class="save-msg" id="efMsg" style="min-height:16px"></div>
        <div class="tbl-wrap"><table><thead><tr><th>Form</th><th>Status</th>${canEdit ? '<th>Answers</th>' : ''}<th></th></tr></thead>
        <tbody>${rows || `<tr><td colspan="${cols}">${error ? `<div class="empty-state">⚠ ${esc(error)}</div>` : forms ? `<div class="empty-state"><div class="empty-icon">📋</div>No forms yet${canEdit ? ' — start with “Order form”' : ''}</div>` : '<div class="empty-state"><span class="spinner"></span>Loading…</div>'}</td></tr>`}</tbody></table></div>
      </div>
      <div class="card"><div class="card-title-row"><div class="card-title">Answers</div>
        <div class="card-actions"><select class="search-input" id="efFilter" aria-label="Show answers from"><option value="0">All forms</option>${(forms || []).map(f => `<option value="${f.id}" ${f.id === answersFor ? 'selected' : ''}>${esc(f.title)}</option>`).join('')}</select></div></div>
        <div id="efAnswers"></div></div>`;
    renderAnswers();
  }
  function renderAnswers() {
    const el = $('#efAnswers'); if (!el) return;
    if (answers === null) { el.innerHTML = '<div class="empty-state"><span class="spinner"></span>Loading…</div>'; return; }
    if (typeof answers === 'string') { el.innerHTML = `<div class="empty-state">⚠ ${esc(answers)}</div>`; return; }
    if (!answers.length) { el.innerHTML = '<div class="empty-state"><div class="empty-icon">✍️</div>No answers yet</div>'; return; }
    el.innerHTML = `<div class="tbl-wrap"><table><thead><tr><th>Customer</th><th>Form</th><th>Answers</th><th>When</th><th></th></tr></thead><tbody>${answers.map((a, i) => `<tr>
      <td><b>${esc(a.name || 'No name')}</b><div style="font-size:12px;color:var(--muted)">${esc(a.phone)}</div></td>
      <td>${esc(a.form_title)}${a.order_no ? `<div><span class="badge draft">Draft #${esc(a.order_no)}</span></div>` : ''}${a.problem ? `<div style="font-size:12px;color:#991B1B">⚠ ${esc(a.problem)}</div>` : ''}</td>
      <td style="white-space:normal;min-width:220px">${a.answers.map(x => `<div style="font-size:13px"><span style="color:var(--muted)">${esc(x.label)}:</span> ${esc(x.value)}</div>`).join('')}</td>
      <td title="${escAttr(new Date(a.created_at).toLocaleString())}">${esc(ago(a.created_at))}</td>
      <td><button class="icon-btn" data-act="chat" data-i="${i}" title="Open chat" aria-label="Open chat">💬</button></td></tr>`).join('')}</tbody></table></div>`;
  }

  const opts = (list, v) => list.map(([k, l]) => `<option value="${k}" ${k === v ? 'selected' : ''}>${l}</option>`).join('');
  function renderEditor() {
    const f = edit;
    root().innerHTML = `<div class="card"><div class="card-title-row"><div class="card-title">${f.id ? 'Edit form' : 'New form'}</div></div>
      <div class="modal-grid">
        <div class="s-sec"><label class="s-lbl" for="efTitle">Form name</label><input class="s-input" id="efTitle" maxlength="120" value="${escAttr(f.title)}" placeholder="e.g. Order details"></div>
        <div class="s-sec"><label class="s-lbl" for="efIntro">Message at the top (optional)</label><input class="s-input" id="efIntro" maxlength="1000" value="${escAttr(f.intro || '')}"></div>
        <div class="s-sec"><label class="s-lbl" for="efThanks">Message after sending (optional)</label><input class="s-input" id="efThanks" maxlength="500" value="${escAttr(f.thanks || '')}" placeholder="Thank you! We will message you soon."></div>
      </div>
      <span class="s-lbl">Questions</span>
      <div id="efRows">${f.fields.map((x, i) => `<div class="ef-q" data-i="${i}">
        <input class="s-input" data-k="label" maxlength="120" value="${escAttr(x.label)}" placeholder="Question" aria-label="Question ${i + 1}">
        <select class="s-input" data-k="type" aria-label="Type of answer">${opts(TYPES, x.type)}</select>
        <select class="s-input" data-k="map" aria-label="Save the answer as">${opts(MAPS, x.map)}</select>
        <label class="ef-req"><input type="checkbox" data-k="required" ${x.required || x.map === 'phone' ? 'checked' : ''} ${x.map === 'phone' ? 'disabled' : ''}> Required</label>
        <div class="row-actions"><button class="icon-btn" data-act="up" data-i="${i}" ${i ? '' : 'disabled'} title="Move up" aria-label="Move up">↑</button><button class="icon-btn danger" data-act="rm" data-i="${i}" title="Remove question" aria-label="Remove question">✕</button></div>
        ${x.type === 'select' ? `<textarea class="s-input ef-opts" data-k="options" rows="3" placeholder="One choice per line" aria-label="Choices">${esc((x.options || []).join('\n'))}</textarea>` : ''}
      </div>`).join('')}</div>
      <button class="save-btn sec" data-act="add" style="margin:4px 0 16px">＋ Add question</button>
      <div><label class="ef-req"><input type="checkbox" id="efOrder" ${f.make_order ? 'checked' : ''}> Add a draft order (Predicted orders) for every answer</label></div>
      <div style="margin-top:8px"><label class="ef-req"><input type="checkbox" id="efActive" ${f.active === false ? '' : 'checked'}> Form is open — customers can fill it in</label></div>
      <div class="s-row" style="margin-top:16px"><button class="save-btn" data-act="save">Save form</button><button class="save-btn sec" data-act="cancel">Cancel</button><span class="save-msg" id="efMsg"></span></div></div>`;
  }
  // What is typed on screen → edit, so adding or moving a question keeps everything.
  function read() {
    edit.title = $('#efTitle').value; edit.intro = $('#efIntro').value; edit.thanks = $('#efThanks').value;
    edit.make_order = $('#efOrder').checked; edit.active = $('#efActive').checked;
    root().querySelectorAll('.ef-q').forEach(row => {
      const x = edit.fields[+row.dataset.i];
      row.querySelectorAll('[data-k]').forEach(el => {
        x[el.dataset.k] = el.type === 'checkbox' ? el.checked : el.dataset.k === 'options' ? el.value.split('\n').map(s => s.trim()).filter(Boolean) : el.value;
      });
    });
  }
  function msg(t, bad) { const el = $('#efMsg'); if (el) { el.textContent = t; el.style.color = bad ? '#991B1B' : ''; } }
  async function save(btn) {
    read(); btn.disabled = true; msg('Saving…');
    try {
      await api('/ecom/forms', 'POST', edit);
      edit = null; await load(); msg('Saved ✓ — copy the link or send it on WhatsApp');
    } catch (e) { btn.disabled = false; msg('⚠ ' + e.message, true); }
  }
  async function copy(url) {
    try { await navigator.clipboard.writeText(url); msg('Link copied ✓'); }
    catch (e) { prompt('Copy this link:', url); }
  }

  function wire() {
    const el = root();
    el.addEventListener('change', ev => {
      if (ev.target.id === 'efFilter') { answersFor = +ev.target.value; answers = null; renderAnswers(); loadAnswers(); return; }
      const k = ev.target.dataset.k;
      if (k !== 'type' && k !== 'map') return;
      read();
      const x = edit.fields[+ev.target.closest('.ef-q').dataset.i];
      if (k === 'type' && x.type === 'phone' && !x.map && !edit.fields.some(f => f.map === 'phone')) x.map = 'phone';
      if (k === 'type' && x.type !== 'phone' && x.map === 'phone') x.map = '';
      if (k === 'map' && x.map === 'phone') { x.type = 'phone'; x.required = true; }
      renderEditor();
    });
    el.addEventListener('click', ev => {
      const b = ev.target.closest('[data-act]'); if (!b) return;
      const act = b.dataset.act, f = (forms || []).find(x => x.id === +b.dataset.id), i = +b.dataset.i;
      if (act === 'new') { edit = { ...JSON.parse(JSON.stringify(STARTERS[b.dataset.kind])), thanks: '', active: true }; renderEditor(); }
      else if (act === 'edit') { edit = JSON.parse(JSON.stringify(f)); renderEditor(); }
      else if (act === 'cancel') { edit = null; render(); }
      else if (act === 'save') save(b);
      else if (act === 'add') { read(); edit.fields.push(q('', 'text')); renderEditor(); el.querySelector('.ef-q:last-child [data-k=label]').focus(); }
      else if (act === 'rm') { read(); edit.fields.splice(i, 1); renderEditor(); }
      else if (act === 'up') { read(); edit.fields.splice(i - 1, 0, edit.fields.splice(i, 1)[0]); renderEditor(); }
      else if (act === 'copy') copy(f.url);
      else if (act === 'wa') window.open('https://wa.me/?text=' + encodeURIComponent(`${f.title}: ${f.url}`), '_blank', 'noopener');
      else if (act === 'view') window.open(f.url, '_blank', 'noopener');
      else if (act === 'del') {
        if (!confirm(`Delete the form “${f.title}”? Its link stops working. Answers already sent are kept.`)) return;
        api('/ecom/forms', 'DELETE', { id: f.id }).then(load, e => msg('⚠ ' + e.message, true));
      } else if (act === 'chat') {
        const a = answers[i];
        if (isEmbedded && parent !== window) parent.postMessage({ source: 'lv-ecom', type: 'ecom:chat', phone: a.phone, name: a.name }, location.protocol === 'file:' ? '*' : location.origin);
        else window.open('https://wa.me/' + String(a.phone).replace(/\D/g, ''), '_blank', 'noopener');
      }
    });
  }
  const st = document.createElement('style');
  st.textContent = `.ef-q{display:grid;grid-template-columns:minmax(0,2fr) minmax(0,1fr) minmax(0,1.2fr) auto auto;gap:8px;align-items:center;padding:8px 0;border-bottom:1px solid var(--line)}
.ef-req{display:inline-flex;align-items:center;gap:6px;font-size:13px;white-space:nowrap}.ef-opts{grid-column:1/-1}
@media(max-width:767px){.ef-q{grid-template-columns:1fr 1fr}.ef-q>[data-k=label]{grid-column:1/-1}.ef-req{white-space:normal}}`;
  document.head.appendChild(st);
  wire();
  window.EcomForms = { open };
  if (root().classList.contains('active')) open();
})();
