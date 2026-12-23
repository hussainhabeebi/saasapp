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
  window.KmcDocs = { on, traveller, post, tag };
})();
