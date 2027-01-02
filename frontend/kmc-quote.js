/* 🧾 KMC: a quotation from the chat, on the phone, the desktop Inbox and the full-screen Inbox alike
   (chats.html, whatever its skin). Pick an earlier quotation or a package, or write a new one; see the PDF's
   page without leaving the chat; one Send. The Worker (cloudflare-worker/kmc-docs.js) sends the message and
   the PDF, then records it all: chat, Trips, pipeline stage, history. This page only shows the result. */
(function () {
  const e = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = v => { const n = parseFloat(v); return isNaN(n) ? 0 : Math.round(n * 100) / 100; };
  const isDay = v => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
  const inDays = n => { const d = new Date(); d.setDate(d.getDate() + n); return new Date(d - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10); };
  const day = v => isDay(v) ? new Date(v + 'T00:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : '';
  const cash = (n, cur) => { try { return new Intl.NumberFormat('en-IN', { style: 'currency', currency: cur || 'INR', minimumFractionDigits: 0, maximumFractionDigits: 2 }).format(n); } catch (_) { return `${cur} ${n}`; } };
  const auth = () => { const h = { ...headers({}) }; delete h['Content-Type']; return h; };
  const F = ['dest', 'dep', 'pax', 'rate', 'cur', 'adv', 'valid', 'inc', 'exc', 'room'];
  const ROOMS = { double: 'Double Sharing', triple: 'Triple Sharing', quad: 'Quad Sharing (4 persons)' };   // kmc-rooms.js

  // What each traveller pays. Quotations and trips from before the rate was kept have only a total.
  const rateOf = q => q.rate || (q.price ? num(q.price / (q.pax || 1)) : '');
  const sums = q => `${q.pax} × ${cash(q.rate, q.cur)}`;

  function text(name, q) {
    const extra = q.charges || [], total = KmcDocs.chargeTotal(q.price, extra);
    return [`Hi ${String(name || 'there').trim().split(/\s+/)[0]} 😊 Here is your quotation:`, `🏔️ *${q.dest}*${isDay(q.dep) ? ' · ' + day(q.dep) : ''} · ${q.pax} traveller${q.pax === 1 ? '' : 's'}`, ROOMS[q.room] ? `🛏️ Room sharing: *${ROOMS[q.room]}*` : '',
      ...(extra.length ? [`Package price: ${cash(q.price, q.cur)}${q.pax > 1 ? ` (${sums(q)} per person)` : ''}`, ...extra.map(x => `${x.type === 'deduct' ? '−' : '+'} ${x.name}: ${cash(x.amount, q.cur)}`)] : []),
      `💰 ${extra.length ? 'Final total' : 'Total'}: *${cash(total, q.cur)}*${q.pax > 1 && !extra.length ? ` (${sums(q)} per person)` : ''}`, q.inc ? `✅ Includes: ${q.inc}` : '',
      q.adv ? `To confirm, an advance of ${cash(q.adv, q.cur)} is needed.` : '', isDay(q.valid) ? `This price is valid till ${day(q.valid)}.` : '', 'Shall I go ahead and book it for you?'].filter(Boolean).join('\n');
  }

  // start: details to begin with (the desktop Inbox passes the customer's trip).
  function open(l, start = {}) {
    if (!l) return;
    if (isIg(l)) { toast('Quotations go out on WhatsApp — this is an Instagram chat.'); return; }
    const name = who(l) || l.Name || '', v0 = { pax: 1, cur: 'INR', valid: inDays(3), ...start }; v0.rate = rateOf(v0);
    const read = root => { const v = k => String(root.querySelector('.q-' + k)?.value || '').trim(); return { dest: v('dest'), dep: v('dep'), pax: parseInt(v('pax'), 10) || 1, rate: num(v('rate')), price: num(num(v('rate')) * (parseInt(v('pax'), 10) || 1)), cur: v('cur').toUpperCase() || 'INR', adv: num(v('adv')), valid: v('valid'), inc: v('inc'), exc: v('exc'), ...(v('room') ? { room: v('room') } : {}), ...(extra?.get().length ? { charges: extra.get() } : {}) }; };
    let extra = null;
    const check = q => {
      if (!q.dest) throw new Error('Add the package or destination.'); if (!(q.price > 0)) throw new Error('Add the rate per person.');
      const wrong = extra?.problem(); if (wrong) throw new Error(wrong);
      if (q.adv > KmcDocs.chargeTotal(q.price, q.charges || [])) throw new Error('The advance is more than the total price.'); return { ...q, lead_id: l.Id };
    };
    const url = p => WORKER + '/kmc/quote' + p, val = k => e(v0[k] || '');
    const root = KmcDocs.sheet({ title: 'Send a quotation', name, phone: l.Phone, file: 'Quotation.pdf',
      fields: `<label class="w q-from" hidden>Start from<select class="q-pick"></select></label>
        <label class="w">Package / destination<input class="q-dest" value="${val('dest')}" placeholder="e.g. Everest Base Camp 12D" maxlength="120"></label>
        <label>Travel date<input class="q-dep" type="date" value="${val('dep')}"></label><label>Travellers<input class="q-pax" type="number" inputmode="numeric" min="1" max="99" value="${val('pax')}"></label>
        <label class="w">Room sharing<select class="q-room"><option value="">Not chosen</option>${Object.entries(ROOMS).map(([k, n]) => `<option value="${k}"${v0.room === k ? ' selected' : ''}>${n}</option>`).join('')}</select></label>
        <label>Rate per person<input class="q-rate" type="number" inputmode="decimal" min="0" step="any" value="${val('rate')}"></label><label>Currency<input class="q-cur" value="${val('cur')}" maxlength="3"></label>
        <div class="w q-total" aria-live="polite" style="font-weight:700"></div><div class="w q-extra"></div>
        <label>Advance to book<input class="q-adv" type="number" inputmode="decimal" min="0" step="any" placeholder="optional" value="${val('adv')}"></label><label>Valid till<input class="q-valid" type="date" value="${val('valid')}"></label>
        <label class="w">Includes<textarea class="q-inc" rows="2" maxlength="600" placeholder="Permits, guide, tents, meals…">${val('inc')}</textarea></label><label class="w">Not included<textarea class="q-exc" rows="2" maxlength="400" placeholder="optional">${val('exc')}</textarea></label>`,
      compose: r => { const q = read(r); return q.dest && q.price > 0 ? text(name, q) : ''; },
      page: async r => (await KmcDocs.send(url('/preview'), auth(), { ...check(read(r)), page: 1 })).svg,
      preview: r => KmcDocs.send(url('/preview'), auth(), check(read(r)), true),
      send: ({ root: r, message }) => KmcDocs.send(url('/send'), auth(), { ...check(read(r)), message, record: 1 }),
      done: (r, message) => sent(l, r, message) });
    extra = KmcDocs.charges(root.querySelector('.q-extra'), { list: v0.charges, base: () => read(root).price, cur: () => read(root).cur });
    const old = q => q && !q.rate && q.price > 0 && q.pax > 1 ? q : null; let was = old(start);
    const total = () => { const q = read(root); root.querySelector('.q-total').innerHTML = q.price > 0 ? `${q.pax} traveller${q.pax === 1 ? '' : 's'} × ${e(cash(q.rate, q.cur))} = ${e(cash(q.price, q.cur))}${was ? `<div style="font-weight:400;font-size:12px;margin-top:3px">⚠️ Taken from an earlier total of ${e(cash(was.price, q.cur))} for ${was.pax}. Check the rate per person.</div>` : ''}` : ''; };
    root.querySelector('.kd-g').addEventListener('input', ev => { if (ev.target.classList.contains('q-rate')) was = null; total(); extra.refresh(); }); total();
    choices(root, l, url, extra, v0, q => { was = old(q); });
  }

  // The list arrives after the sheet is open, so writing never waits for it.
  async function choices(root, l, url, extra, v0, from) {
    let d; try { d = await apiJson(url('/list?lead_id=' + encodeURIComponent(l.Id))); } catch (_) { return; }
    const opts = [], add = (label, q) => `<option value="${opts.push(q) - 1}">${e(label)}</option>`;
    const line = q => `${q.dest} · ${cash(KmcDocs.chargeTotal(q.price, q.charges || []), q.cur)}`, grp = (t, xs) => xs.length ? `<optgroup label="${t}">${xs.join('')}</optgroup>` : '';
    const html = grp('Sent to this customer', (d.mine || []).map(x => add(`${x.quote_no} · ${line(x.q)}`, x.q)))
      + grp('Packages', (d.packages || []).map(p => add(p.price ? `${p.name} · ${cash(p.price, p.cur)} per person` : p.name, { dest: p.name, cur: p.cur, rate: p.price || '' })))
      + grp('Recent quotations', (d.recent || []).map(q => add(line(q), { ...q, dep: '', valid: '' })));
    if (!html || !root.isConnected) return;
    const pick = root.querySelector('.q-pick'); pick.innerHTML = `<option value="">New quotation</option>${html}`; pick.closest('.q-from').hidden = false;
    const box = k => root.querySelector('.q-' + k);
    pick.addEventListener('change', () => {
      const q = opts[pick.value]; if (!q) return;
      from(q); const x = 'rate' in q ? q : { ...q, rate: rateOf(q) };
      for (const k of F) if (x[k] !== undefined) box(k).value = x[k] || '';
      extra.set(q.charges);
      if (!box('pax').value) box('pax').value = 1;
      // An old "valid till" would go out already expired.
      if (!isDay(box('valid').value) || box('valid').value < inDays(0)) box('valid').value = inDays(3);
      if (box('dep').value && box('dep').value < inDays(0)) box('dep').value = '';
      box('dest').dispatchEvent(new Event('input', { bubbles: true }));
    });
    // The customer's trip holds only the final total. When it came from their last quotation, open that one,
    // so its rate and charges show as they were instead of hiding inside one figure.
    const last = (d.mine || [])[0]?.q, same = last && (last.charges?.length || last.rate) && !extra.get().length && box('dest').value === last.dest && num(v0.price) === KmcDocs.chargeTotal(last.price, last.charges || []);
    if (same) { pick.value = '0'; pick.dispatchEvent(new Event('change')); }
  }

  function sent(l, r, message) {
    if (r.via !== 'template') try { const m = pushLocal(l, { role: 'assistant', content: message, attachment: { kind: 'document', type: 'application/pdf', name: 'Quotation.pdf', url: r.url || '' } }); setMsgStatus(l, m, null); } catch (_) {}
    const s = r.stage;
    if (s) {
      Object.assign(l, s.patch, { Id: l.Id });
      if (l._v2) Object.assign(l._v2, { travel_status: s.patch.TravelStatus, board_stage: s.patch.TravelStatus, board_stage_label: s.label, board_stage_grp: s.grp }, s.patch.Stage ? { stage: s.patch.Stage } : {});
      if (typeof embedded !== 'undefined' && embedded) toParent('lead_patch', { leadId: l.Id, patch: s.patch });
      repaintAfterAct([l.Id]);
    }
    if (current && String(current.Id) === String(l.Id)) refreshMessages(l);   // the recorded message and its line in the chat
    window.lvTripsReload?.();
    toast(`Quotation ${r.quote_no || ''} ${KmcDocs.sentNote(r)}${s ? ` · moved to ${s.label}` : ''}${r.warn?.length ? `. Not updated: ${r.warn.join(', ')}` : ''}`);
  }
  // 🎒 Booking: the customer's name and number go straight into KMC's booking form (kmc-book.js). Inside KMC's own
  // pages (book=1) the form opens over the chat; from the phone app or the full-screen Inbox KMC opens with it.
  function book() {
    const l = current; if (!l) return;
    if (params.get('book') === '1' && embedded) return toParent('book', { leadId: l.Id, name: l.Name || '', phone: l.Phone || '' });
    (embedded ? window.parent : window).location.href = `kmc.html${params.get('skin') === 'm' || innerWidth <= 700 ? '?app=1' : ''}#book-${encodeURIComponent(l.Id)}`;
  }
  const shell = window.buildShell;
  if (typeof shell === 'function') window.buildShell = function () {
    shell.apply(this, arguments);
    const menu = document.getElementById('menuBtn'); if (!menu || !current || !KmcDocs.on(clientRecord)) return;
    const b = document.createElement('button'); b.type = 'button'; b.id = 'kmcBookBtn'; b.title = 'New booking for this customer'; b.textContent = '🎒 Book'; b.onclick = book;
    b.style.cssText = 'flex:none;height:38px;padding:0 10px;border:0;border-radius:14px;background:#14352B;color:#fff;font:600 13px Inter,system-ui,sans-serif;white-space:nowrap;cursor:pointer'; menu.before(b);
  };
  window.lvKmcQuote = () => { if (current) open(current, window.lvKmcQuoteStart?.(current) || {}); };
})();
