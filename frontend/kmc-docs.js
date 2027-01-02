/* KMC: quotations and itineraries go out once (travel-agency.html, dashboard.html, chats.html).
   The Worker refuses a second send of the same document (409 already_sent, kmc-crm.js); this asks
   "send it again?" with the last send shown, and repeats the request with that attempt number.
   Also gives the customer's permanent Traveller ID, printed on the document. */
(function () {
  const on = c => String(c?.custom_dashboard || '').trim().toLowerCase() === 'kmc';
  const sentText = x => {
    const d = new Date(x.at || 0), when = x.at && !isNaN(d) ? d.toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'earlier';
    return `${x.title || 'This document'} was already sent${x.recipient ? ' to ' + x.recipient : ''} on ${when}${x.sent_by ? ' by ' + String(x.sent_by).split('@')[0] : ''}.`;
  };
  async function traveller(base, headers, lead) {
    if (!lead?.Id) return '';
    try { const r = await fetch(`${base}/kmc/traveller?lead_id=${encodeURIComponent(lead.Id)}`, { headers }); return r.ok ? (await r.json()).traveller_no || '' : ''; } catch (e) { return ''; }
  }
  // fetch() that asks before a repeat. FormData or a JSON string body. Said no → an error with .cancelled.
  async function post(url, init) {
    const r = await fetch(url, init);
    if (r.status !== 409) return r;
    const d = await r.clone().json().catch(() => ({}));
    if (d.code !== 'already_sent' || !d.last || d.last.status === 'sending') return r;
    if (!confirm(sentText(d.last) + '\n\nSend it again?')) throw Object.assign(new Error('Not sent again. ' + sentText(d.last)), { cancelled: true });
    let body = init.body;
    if (typeof body === 'string') body = JSON.stringify({ ...JSON.parse(body), resend: d.last.attempt }); else body.set('resend', String(d.last.attempt));
    return fetch(url, { ...init, body });
  }
  // What the Worker needs to recognise the document.
  function tag(fd, lead, kind, key, title) { fd.append('share_kind', kind); fd.append('share_key', key); fd.append('share_title', title); fd.append('share_lead', String(lead.Id)); }

  /* 💬 One sheet for "message + PDF": the message to edit, the PDF to look at, one Send. The Worker sends
     both to the customer as a single WhatsApp message (cloudflare-worker/kmc-docs.js).
     o = {title, name, phone, fields?, message | compose(root), file, preview(root), send({root, message}) → {via},
          other?: {label, run(message, root)}, done?(result, message), page?(root)}  — preview gives the PDF as a
     Blob; page gives the same page as an SVG string, shown inside the sheet (a phone can't show a PDF there). */
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const CSS = `.kc{display:grid;grid-template-columns:minmax(0,1fr);gap:8px;margin:4px 0 10px}.kc-t{display:flex;flex-wrap:wrap;gap:2px 8px;align-items:baseline;font-size:13px}.kc-t small{font-weight:400;opacity:.75}.kc-l{display:grid;gap:8px}.kc-l:empty,.kc-s:empty{display:none}
.kc-r{display:grid;grid-template-columns:minmax(0,1fr) 104px 120px 42px;gap:8px}.kc-r>*{min-width:0}.kc .kc-x,.kc .kc-a{min-height:42px;border:1px solid #cfd8d3;border-radius:10px;background:transparent;color:inherit;font:600 14px Inter,system-ui,sans-serif;cursor:pointer}.kc .kc-a{justify-self:start;padding:0 14px}.kc-s{font-size:13px;font-weight:700}
@media(max-width:640px){.kc-r{grid-template-columns:104px minmax(0,1fr) 42px;padding-bottom:10px;border-bottom:1px solid #cfd8d3}.kc-r .kc-n{grid-column:1/-1}}
.kd-ov{position:fixed;inset:0;z-index:9000;background:rgba(8,28,22,.5);display:flex;align-items:center;justify-content:center;padding:14px}
.kd{position:relative;box-sizing:border-box;width:100%;max-width:540px;max-height:92vh;max-height:92dvh;display:flex;flex-direction:column;background:#fff;color:#13241d;border-radius:16px;box-shadow:0 24px 60px rgba(8,28,22,.35);font:14px/1.45 Inter,system-ui,sans-serif;overflow:hidden}
.kd *{box-sizing:border-box}.kd-h{display:flex;align-items:center;gap:10px;padding:14px 16px;border-bottom:1px solid #e3e9e5}.kd-h>div{flex:1;min-width:0}.kd-h b{display:block;font-size:16px}.kd-h small{color:#5b6b63;font-size:12.5px;overflow-wrap:anywhere}
.kd-h button{width:40px;height:40px;border:0;border-radius:10px;background:#f0f3f1;font-size:16px;cursor:pointer;color:inherit}
.kd-b{flex:1;min-height:0;overflow:auto;padding:14px 16px;display:grid;grid-template-columns:minmax(0,1fr);gap:12px;align-content:start}
.kd-g{display:grid;grid-template-columns:1fr 1fr;gap:10px}.kd-g .w{grid-column:1/-1}.kd label{display:grid;gap:4px;font-size:12px;font-weight:600;color:#5b6b63;min-width:0}
.kd input,.kd textarea,.kd select{width:100%;min-width:0;min-height:42px;border:1px solid #cfd8d3;border-radius:10px;padding:9px 11px;font:400 16px/1.4 Inter,system-ui,sans-serif;color:#13241d;background:#fff}
.kd textarea.m{min-height:150px;resize:vertical}.kd-pdf{display:flex;align-items:center;gap:10px;border:1px solid #cfd8d3;border-radius:12px;padding:9px 12px;background:#f7faf8}.kd-pdf div{flex:1;min-width:0}.kd-pdf b{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13.5px}.kd-pdf small,.kd-n{color:#5b6b63;font-size:12px}
.kd .bt,.kd-pv .bt{min-height:42px;border:1px solid #cfd8d3;border-radius:11px;background:#fff;color:#13241d;padding:0 14px;font:600 14px Inter,system-ui,sans-serif;cursor:pointer;white-space:nowrap}.kd .bt.go,.kd-pv .bt.go{background:#128c5e;border-color:#128c5e;color:#fff;min-height:48px;font-size:15px;flex:1 1 auto}.kd .bt:disabled{opacity:.55;cursor:default}
.kd-e{color:#b3261e;background:#fdecea;border-radius:10px;padding:9px 11px;font-size:13px}.kd-e:empty{display:none}
.kd-v{position:absolute;inset:0;z-index:1;display:flex;flex-direction:column;background:#e9eeeb}.kd-v .p{flex:1;min-height:0;overflow:auto;padding:12px;-webkit-overflow-scrolling:touch}.kd-v img{display:block;width:100%;height:auto;background:#fff;border-radius:6px;box-shadow:0 2px 12px rgba(8,28,22,.18)}.kd-v .kd-f{background:#fff}
.kd-pv{position:fixed;inset:0;z-index:9100;display:flex;flex-direction:column;background:#e9eeeb;color:#13241d;font:14px/1.45 Inter,system-ui,sans-serif}.kd-pvh{display:flex;align-items:center;gap:10px;padding:calc(8px + env(safe-area-inset-top)) 8px 8px 16px;background:#fff;border-bottom:1px solid #e3e9e5}.kd-pvh b{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.kd-pvh button{width:44px;height:44px;border:0;border-radius:10px;background:#f0f3f1;font-size:16px;color:inherit}
.kd-pv .p{flex:1;min-height:0;overflow:auto;padding:12px;-webkit-overflow-scrolling:touch}.kd-pv p{text-align:center;color:#5b6b63;margin:40px 16px}.kd-pv canvas{display:block;width:100%;height:auto;max-width:820px;margin:0 auto 12px;background:#fff;border-radius:6px;box-shadow:0 2px 12px rgba(8,28,22,.18)}.kd-pv .kd-f{background:#fff}
.kd-to{display:grid;grid-template-columns:minmax(0,1fr);gap:6px}.kd-to span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.kd-to button{display:flex;justify-content:space-between;gap:10px;min-height:46px;align-items:center;text-align:left;border:1px solid #cfd8d3;border-radius:11px;background:#fff;color:#13241d;padding:8px 12px;font:600 14px Inter,system-ui,sans-serif;cursor:pointer}.kd-to button small{font-weight:400;color:#5b6b63;white-space:nowrap}.kd-to .on{border-color:#128c5e;background:#e8f6ef}.kd-to:empty{display:none}
.kd-f{display:flex;gap:8px;flex-wrap:wrap;padding:12px 16px calc(12px + env(safe-area-inset-bottom));border-top:1px solid #e3e9e5}
@media(max-width:640px){.kd-ov{align-items:flex-end;padding:0}.kd{max-width:none;border-radius:18px 18px 0 0}.kd-f .bt.go{flex:1 1 100%;order:-1}.kd-f .bt{flex:1}}`;
  /* ➕ Additional charges: this customer's extras or deductions on a quotation or an itinerary. The package
     price itself never changes. A list is [{name, amount, type: 'add' | 'deduct'}]; an itinerary keeps it as JSON. */
  const cents = n => Math.round((Number(n) || 0) * 100) / 100;
  function chargeList(raw) {
    let a = raw; if (typeof a === 'string') try { a = JSON.parse(a || '[]'); } catch (e) { a = []; }
    return (Array.isArray(a) ? a : []).map(x => ({ name: String(x?.name || '').replace(/\s+/g, ' ').trim(), amount: cents(x?.amount), type: x?.type === 'deduct' ? 'deduct' : 'add' })).filter(x => x.name && x.amount > 0);
  }
  const chargeTotal = (base, list) => cents(list.reduce((n, x) => n + (x.type === 'deduct' ? -x.amount : x.amount), cents(base)));
  /* The editor, drawn into host. o = {list, base() → package price, cur() → currency, note?}.
     → {get() → the complete rows, set(list), refresh(), problem() → what is wrong, or ''} */
  function charges(host, o) {
    css(); host.classList.add('kc');
    host.innerHTML = `<div class="kc-t"><b>Additional charges</b><small>${esc(o.note || 'Optional. Only for this customer.')}</small></div><div class="kc-l"></div><button type="button" class="kc-a">+ Add charge</button><div class="kc-s" aria-live="polite"></div>`;
    const box = host.querySelector('.kc-l'), sumBox = host.querySelector('.kc-s'), cash = n => `${o.cur() || 'INR'} ${cents(n).toLocaleString('en-IN')}`;
    const row = (x = {}) => box.insertAdjacentHTML('beforeend', `<div class="kc-r"><input class="form-input kc-n" aria-label="What the charge is for" placeholder="e.g. First-class train upgrade" maxlength="120" value="${esc(x.name || '')}"><select class="form-input kc-k" aria-label="Add or deduct"><option value="add">Add</option><option value="deduct"${x.type === 'deduct' ? ' selected' : ''}>Deduct</option></select><input class="form-input kc-m" aria-label="Amount" type="number" inputmode="decimal" min="0" step="any" placeholder="Amount" value="${esc(x.amount || '')}"><button type="button" class="kc-x" aria-label="Delete this charge">✕</button></div>`);
    const rows = () => [...box.children].map(r => ({ name: r.querySelector('.kc-n').value.trim(), amount: r.querySelector('.kc-m').value.trim(), type: r.querySelector('.kc-k').value })).filter(x => x.name || x.amount);
    const get = () => chargeList(rows());
    const refresh = () => { const list = get(), base = cents(o.base()); sumBox.textContent = !list.length ? '' : base ? `Package price ${cash(base)} → Final total ${cash(chargeTotal(base, list))}` : `Additional charges ${cash(chargeTotal(0, list))}`; };
    const changed = () => { refresh(); host.dispatchEvent(new Event('input', { bubbles: true })); };
    host.addEventListener('input', refresh);
    host.addEventListener('click', e => {
      if (e.target.closest('.kc-a')) { row(); box.lastElementChild.querySelector('.kc-n').focus(); }
      const x = e.target.closest('.kc-x'); if (x) { x.closest('.kc-r').remove(); changed(); }
    });
    const set = list => { box.innerHTML = ''; chargeList(list).forEach(row); refresh(); };
    set(o.list);
    return { get, set, refresh, problem() {
      for (const x of rows()) {
        if (!x.name) return 'Write what each additional charge is for.';
        if (!(cents(x.amount) > 0)) return `Add the amount for "${x.name}".`;
        if (/[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u.test(x.name)) return `Please write "${x.name}" in English letters: the PDF can't show other scripts.`;
      }
      if (rows().length > 30) return 'Up to 30 additional charges can be added.';
      const base = cents(o.base()); return base && !(chargeTotal(base, get()) > 0) ? 'The deductions are as much as the package price or more.' : '';
    } };
  }
  // KMC → Settings: the terms and the cancellation policy, read fresh for each PDF so a change shows at once.
  async function policies(base, headers) {
    let r; try { r = await fetch(`${base}/kmc/settings`, { headers }); } catch (e) {}
    if (!r?.ok) throw new Error("Your terms and cancellation policy couldn't be loaded, so the PDF was not made. Please try again.");
    const s = (await r.json()).settings || {}; return { terms: String(s.terms || '').trim(), cancellation: String(s.cancellation_policy || '').trim() };
  }
  /* The same two parts on a PDF made in the browser (jsPDF, travel-agency.html). Its font has no ₹ or emoji.
     o = {x, y, w, bottom, accent, ink, soft}; both return where the next thing goes. */
  const pdfText = s => String(s ?? '').replace(/\r/g, '').replace(/₹\s*/g, 'Rs. ').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—−]/g, '-').replace(/[▪●◦‣]/g, '•').replace(/\t/g, ' ').normalize('NFC').replace(/[^\n\x20-\x7E\xA0-\xFF•]/g, '');
  function pdfCharges(doc, { x, y, w, bottom, accent, ink, soft, base, cur, list, tax = 0 }) {
    const cash = n => `${cur} ${cents(n).toLocaleString()}`, room = h => { if (y + h > bottom) { doc.addPage(); y = 50; } }, right = x + w - 12;
    room(80); doc.setFillColor(...accent); doc.rect(x, y, w, 22, 'F'); doc.setFont('helvetica', 'bold'); doc.setFontSize(8.5); doc.setTextColor(255, 255, 255);
    doc.text('ITEM', x + 12, y + 14); doc.text('AMOUNT', right, y + 14, { align: 'right' }); y += 22;
    const line = (name, amount, total) => {
      doc.setFont('helvetica', total ? 'bold' : 'normal'); doc.setFontSize(total ? 10.5 : 9.5);
      const names = doc.splitTextToSize(pdfText(name), w - 170), h = 8 + names.length * 12; room(h);
      if (total) { doc.setFillColor(...soft); doc.rect(x, y, w, h, 'F'); }
      doc.setTextColor(...(total ? ink : [20, 20, 20])); doc.text(names, x + 12, y + 13); doc.text(amount, right, y + 13, { align: 'right' }); y += h;
      doc.setDrawColor(220); doc.setLineWidth(0.5); doc.line(x, y, x + w, y);
    };
    if (base) line('Package price', cash(base));
    list.forEach(c => line(c.name, `${c.type === 'deduct' ? '-' : '+'} ${cash(c.amount)}`));
    const sum = chargeTotal(base, list), vat = cents(sum * tax / 100);
    if (tax) line(`Tax @ ${tax}%`, cash(vat));
    line(base ? 'Final total' : 'Additional charges total', cash(sum + vat), true);
    doc.setTextColor(0); return y + 16;
  }
  // Each text under its own heading, running on to as many pages as it needs.
  function pdfPolicies(doc, { x, y, w, bottom, ink, texts }) {
    for (const [title, v] of texts) {
      const t = pdfText(v).trim(); if (!t) continue;
      if (y + 44 > bottom) { doc.addPage(); y = 50; }
      doc.setFont('helvetica', 'bold'); doc.setFontSize(11); doc.setTextColor(...ink); doc.text(title, x, y + 10); y += 26;
      const type = () => { doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(60); }; type();
      for (const l of doc.splitTextToSize(t, w)) { if (y > bottom) { doc.addPage(); y = 50; type(); } if (l) doc.text(l, x, y); y += l ? 12 : 7; }
      y += 12;
    }
    doc.setTextColor(0); return y;
  }
  const css = () => { if (!document.getElementById('kdCss')) { const s = document.createElement('style'); s.id = 'kdCss'; s.textContent = CSS; document.head.appendChild(s); } };
  function sheet(o) {
    css();
    const ov = document.createElement('div'); ov.className = 'kd-ov';
    ov.innerHTML = `<div class="kd" role="dialog" aria-modal="true" aria-label="${esc(o.title)}"><div class="kd-h"><div><b>${esc(o.title)}</b><small>${o.phone ? `To ${esc(o.name || 'customer')} · ${esc(o.phone)}` : o.pick ? 'As one WhatsApp message' : `${esc(o.name || 'This customer')} has no WhatsApp number — add it first`}</small></div><button type="button" data-kd="x" aria-label="Close">✕</button></div>
      <div class="kd-b">${o.fields ? `<div class="kd-g">${o.fields}</div>` : ''}<label>Message sent with the PDF<textarea class="m" data-kd-msg maxlength="900"></textarea></label>
        <div class="kd-pdf"><span aria-hidden="true">📄</span><div><b>${esc(o.file)}</b><small>Attached to the message</small></div><button type="button" class="bt" data-kd="${o.page ? 'page' : 'pdf'}">${o.page ? 'Preview' : 'View PDF'}</button></div>
        <div class="kd-n">The message and the PDF reach the customer together. If they haven't written to you in the last 24 hours, WhatsApp allows only its approved wording, so that goes instead with a link to the PDF.</div><div class="kd-e" role="alert"></div></div>
      <div class="kd-f"><button type="button" class="bt" data-kd="x">Cancel</button>${o.other ? `<button type="button" class="bt" data-kd="other">${esc(o.other.label)}</button>` : ''}<button type="button" class="bt go" data-kd="send" ${o.phone || o.pick ? '' : 'disabled'}>💬 Send message + PDF</button></div></div>`;
    document.body.appendChild(ov);
    const root = ov.firstElementChild, box = root.querySelector('[data-kd-msg]'), err = root.querySelector('.kd-e'), send = root.querySelector('[data-kd="send"]');
    let edited = false, busy = false;
    const fill = () => { if (!edited) box.value = String(o.compose ? o.compose(root) : o.message || '').slice(0, 900); };
    const key = e => { if (e.key === 'Escape' && !busy) { e.stopPropagation(); if (root.querySelector('.kd-v')) back(); else close(); } };
    const view = svg => {
      const v = document.createElement('div'); v.className = 'kd-v';
      v.innerHTML = `<div class="p"><img alt="${esc(o.file)} preview"></div><div class="kd-f"><button type="button" class="bt" data-kd="back">Edit</button><button type="button" class="bt" data-kd="pdf">Open PDF</button><button type="button" class="bt go" data-kd="send" ${o.phone ? '' : 'disabled'}>💬 Send message + PDF</button></div>`;
      v.querySelector('img').src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg); root.appendChild(v);
    }, back = () => root.querySelector('.kd-v')?.remove();
    const close = () => { ov.remove(); document.removeEventListener('keydown', key, true); };
    fill(); document.addEventListener('keydown', key, true);
    root.addEventListener('input', e => { if (e.target === box) edited = !!box.value.trim(); else fill(); });
    root.addEventListener('click', async e => {
      const b = e.target.closest('[data-kd]'); if (!b || busy) return; const k = b.dataset.kd, was = b.textContent; err.textContent = '';
      if (k === 'x') return close();
      if (k === 'back') return back();
      if (k === 'other') { const m = box.value; close(); return o.other.run(m, root); }
      busy = b.disabled = true; b.textContent = k === 'pdf' || k === 'page' ? 'Opening…' : 'Sending…';
      try {
        if (k === 'pdf') show(await o.preview(root), o.file);
        else if (k === 'page') view(await o.page(root));
        else { if (!box.value.trim()) throw new Error('Write a message first.'); const m = box.value.trim(), r = await o.send({ root, message: m }); close(); o.done?.(r, m); }
      } catch (x) { back(); err.textContent = x.message || 'Something went wrong. Try again.'; err.scrollIntoView({ block: 'nearest' }); }
      busy = b.disabled = false; b.textContent = was;
    });
    if (matchMedia('(min-width:641px)').matches) (root.querySelector('.kd-g input') || box).focus();
    return root;
  }
  /* 📄 The PDF on screen, inside the app: a phone can't show one in a frame, and in the Android app a new
     window or the print screen closes Leadvyne. Pages are drawn with pdf.js (vendor/pdfjs); Share hands the
     file to any app on the phone. act = {label, run} adds a main button. */
  const phone = () => !!window.LV_TWA || matchMedia('(max-width:640px)').matches;
  let pdfjs = null;
  const loadPdfjs = () => pdfjs || (pdfjs = new Promise((ok, no) => {
    const go = () => { window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdfjs/pdf.worker.min.js?v=3.11.174'; ok(window.pdfjsLib); };
    if (window.pdfjsLib) return go();
    const s = document.createElement('script'); s.src = 'vendor/pdfjs/pdf.min.js?v=3.11.174'; s.onload = go; s.onerror = () => { pdfjs = null; s.remove(); no(new Error('PDF viewer unavailable')); }; document.head.appendChild(s);
  }));
  const save = (blob, name) => { const a = document.createElement('a'), url = URL.createObjectURL(blob); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 60000); };
  async function share(blob, name) {
    const f = new File([blob], name, { type: 'application/pdf' });
    if (navigator.canShare?.({ files: [f] })) { try { return await navigator.share({ files: [f], title: name }); } catch (e) { if (e.name === 'AbortError') return; } }
    save(blob, name);
  }
  async function view(blob, name, act) {
    css();
    const v = document.createElement('div'); v.className = 'kd-pv'; v.setAttribute('role', 'dialog'); v.setAttribute('aria-modal', 'true'); v.setAttribute('aria-label', name);
    v.innerHTML = `<div class="kd-pvh"><b>${esc(name)}</b><button type="button" data-v="x" aria-label="Close">✕</button></div><div class="p"><p>Opening the PDF…</p></div><div class="kd-f"><button type="button" class="bt" data-v="share">Share / save</button>${act ? `<button type="button" class="bt go" data-v="act">${esc(act.label)}</button>` : ''}</div>`;
    const close = () => { v.remove(); document.removeEventListener('keydown', key, true); }, key = e => { if (e.key === 'Escape') { e.stopImmediatePropagation(); close(); } };
    v.onclick = e => { const k = e.target.closest('[data-v]')?.dataset.v; if (k === 'x') close(); else if (k === 'share') share(blob, name); else if (k === 'act') { close(); act.run(); } };
    document.body.appendChild(v); document.addEventListener('keydown', key, true);
    const box = v.querySelector('.p');
    try {
      const lib = await loadPdfjs(), doc = await lib.getDocument({ data: new Uint8Array(await blob.arrayBuffer()) }).promise;
      for (let n = 1; n <= doc.numPages && v.isConnected; n++) {
        const pg = await doc.getPage(n), vp = pg.getViewport({ scale: 1 }), c = document.createElement('canvas'), scale = Math.min(2.5, (box.clientWidth - 24) * Math.min(3, devicePixelRatio || 1) / vp.width), sized = pg.getViewport({ scale });
        c.width = sized.width; c.height = sized.height; await pg.render({ canvasContext: c.getContext('2d'), viewport: sized }).promise;
        if (n === 1) box.innerHTML = ''; box.appendChild(c);
      }
      doc.destroy();
    } catch (e) { if (!box.querySelector('canvas')) box.innerHTML = '<p>The PDF is ready, but it can\'t be shown here. Tap “Share / save” to open it.</p>'; }
  }
  function show(blob, name) {
    if (phone()) return void view(blob, name);
    const url = URL.createObjectURL(blob); let w = null; try { w = window.open(url, '_blank'); } catch (e) {}
    if (!w) { const a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove(); }
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
  // POST that asks before a repeat; an error carries the Worker's reason. blob: the answer is a PDF.
  async function send(url, headers, body, blob) {
    const r = await post(url, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (r.ok && blob) return r.blob();
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || (d.code === 'already_sent' ? 'This is being sent right now by someone else. Check the chat before you try again.' : 'Not sent (HTTP ' + r.status + ')'));
    return d;
  }
  const sentNote = r => r?.via === 'template' ? "sent with WhatsApp's approved wording and a link to the PDF (no reply from the customer in 24 hours)" : 'sent — message and PDF together';
  window.KmcDocs = { on, traveller, post, tag, sheet, send, sentNote, phone, view, charges, chargeList, chargeTotal, policies, pdfCharges, pdfPolicies };
})();
