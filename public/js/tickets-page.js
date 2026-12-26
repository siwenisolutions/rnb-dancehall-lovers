/* /tickets — the unlisted "sold out on Megaticket" page. Lists upcoming
   events that sell tickets on this site; each card's Buy tickets button opens
   the same checkout as everywhere else. It also carries the status check: a
   cash buyer types their reservation reference (RDL…) or a ticket code and
   sees where the ticket sits on the Not sold → Held → Sold → Checked in chain. */
(function () {
  'use strict';
  var R = window.RNB;
  if (!R) return;

  var list = document.getElementById('tkEvents');
  if (list) {
    R.api('/api/events').then(function (d) {
      var evs = (d.upcoming || []).filter(function (e) { return e.ticket_price_cents > 0; });
      list.textContent = '';
      if (!evs.length) {
        list.appendChild(R.el('div', { class: 'empty-state', style: 'grid-column:1/-1;margin-top:0' }, [
          R.el('b', { text: 'No events on sale here right now' }),
          R.el('p', { text: 'Check the events page. When tickets for an event are sold here instead of Megaticket, they will appear here.' })
        ]));
        return;
      }
      evs.forEach(function (ev) { list.appendChild(R.eventCard(ev)); });
    }, function () {
      list.textContent = '';
      list.appendChild(R.el('p', { class: 'status-msg', text: 'Could not load events just now. Please refresh.' }));
    });
  }

  // ---- status check: reservation reference or ticket code ----
  var form = document.getElementById('tkTrackForm');
  var input = document.getElementById('tkTrackInput');
  var out = document.getElementById('tkTrackResult');
  if (!form || !input || !out) return;

  var CHAIN = ['Not sold', 'Held', 'Sold', 'Checked in'];
  // An order's place on the chain: a cash reservation waits at "Held"; the
  // codes stay reserved until the admin marks it paid.
  var ORDER_STEP = { pending: 1, paid: 2, sent: 2, delivered: 2 };

  function notice(text) {
    out.textContent = '';
    out.appendChild(R.el('p', { class: 'status-msg', text: text }));
  }
  function show(bad, step, title, lines) {
    var row = R.el('div', { class: 'tkv-chain' });
    var labels = R.el('div', { class: 'tkv-chain-labels' });
    CHAIN.forEach(function (label, i) {
      var on = !bad && step != null && i <= step;
      row.appendChild(R.el('i', { class: on ? 'on' : (bad ? 'bad' : '') }));
      labels.appendChild(R.el('span', { class: on ? 'on' : '', text: label }));
    });
    var cls = bad ? 'tkv-bad' : (step >= 2 ? 'tkv-ok' : 'tkv-warn');
    var kids = [
      R.el('div', { class: 'tkv-track' }, [row, labels]),
      R.el('h2', { class: 'display tkv-title ' + cls, text: title })
    ];
    lines.forEach(function (l) { kids.push(R.el('p', { class: 'tkv-line', text: l })); });
    out.textContent = '';
    out.appendChild(R.el('div', { class: 'tkv-card' }, kids));
  }

  function look(raw) {
    var v = raw.trim().toUpperCase();
    if (!v) { notice('Type your reservation reference or ticket code first.'); return; }
    // A reservation reference: fetch the order and show the chain.
    if (/^RDL[0-9A-F]{8,64}$/.test(v)) {
      notice('Checking your reservation…');
      R.api('/api/ticket-orders/' + v).then(function (o) {
        var bad = o.status === 'failed' || o.status === 'cancelled';
        var step = ORDER_STEP[o.status] != null ? ORDER_STEP[o.status] : 1;
        var lines = [];
        if (o.event) {
          if (o.event.starts_at) lines.push(R.fmtLong(o.event.starts_at));
          if (o.event.venue) lines.push(o.event.venue);
        }
        if (bad) lines.push(o.error ? 'This order did not go through: ' + o.error : 'This order was cancelled.');
        else if (step >= 2) lines.push('Payment confirmed — your ticket is sold and valid. Show it at the door.');
        else lines.push(o.cash
          ? 'Your ticket is held and reserved in your name. Pay in cash and we will confirm on WhatsApp — it unlocks the moment payment is received.'
          : 'Your ticket is held while we wait for your payment to be approved.');
        lines.push('Reference ' + o.ref);
        show(bad, bad ? null : step, (o.event && o.event.title) || 'Ticket order', lines);
      }, function () {
        notice('We could not find that reservation. Check the reference and try again.');
      });
      return;
    }
    // A ticket code: hand over to the full ticket status page.
    if (/^[A-Z0-9-]{6,24}$/.test(v)) { location.href = '/ticket/' + encodeURIComponent(v); return; }
    notice('That does not look like a reservation reference or a ticket code.');
  }

  form.addEventListener('submit', function (e) { e.preventDefault(); look(input.value); });
})();
