/* Ticket check page (/ticket/CODE) — what a scanned QR code lands on.
   The ticket's status decides what the visitor sees: not bought yet, being
   purchased, valid, already checked in, void, or the event has passed. */
(function () {
  'use strict';
  var R = window.RNB;
  var box = document.getElementById('ticketCheck');
  if (!R || !box) return;

  var code = (location.pathname.match(/^\/ticket\/([A-Za-z0-9-]+)/) || [])[1] || '';

  function card(word, title, lines, cta) {
    var cls = {
      valid: 'tkv-ok', used: 'tkv-dim', void: 'tkv-bad', expired: 'tkv-dim',
      not_bought: 'tkv-warn', being_purchased: 'tkv-warn', missing: 'tkv-bad'
    }[word] || 'tkv-dim';
    var kids = [
      R.el('p', { class: 'tkv-code', text: code }),
      R.el('h1', { class: 'display tkv-title ' + cls, text: title }),
    ];
    lines.forEach(function (l) { kids.push(R.el('p', { class: 'tkv-line', text: l })); });
    if (cta) kids.push(R.el('p', { class: 'tkv-cta' }, [cta]));
    box.textContent = '';
    box.appendChild(R.el('div', { class: 'tkv-card ' + cls }, kids));
  }

  function eventLines(ev) {
    var lines = [ev.title];
    if (ev.venue) lines.push(ev.venue);
    if (ev.starts_at) lines.push(R.fmtLong(ev.starts_at));
    return lines;
  }

  function render(v) {
    if (!v.found) {
      card('missing', 'Ticket not recognised', [
        'This code does not match any ticket we have printed.',
        'Check you scanned the whole code, or ask the seller for a new one.'
      ]);
      return;
    }
    var ev = v.event || {};
    var evHref = ev.id ? '/events/' + ev.id : '/events';
    var buyBtn = R.el('a', { class: 'btn btn-primary', href: evHref, text: 'Get tickets' });
    var viewBtn = R.el('a', { class: 'btn btn-ghost', href: evHref, text: 'View event' });
    switch (v.word) {
      case 'valid':
        card('valid', 'Valid ticket', eventLines(ev).concat([
          'Show this page or your ticket pass at the door.',
          'One scan per person — the ticket is marked as used once you are checked in.'
        ]), viewBtn);
        break;
      case 'used':
        card('used', 'Already checked in', eventLines(ev).concat([
          'This ticket was already used at the door.',
          'If you believe this is a mistake, speak to a member of staff.'
        ]));
        break;
      case 'void':
        card('void', 'Ticket not valid', eventLines(ev).concat([
          'This ticket has been cancelled and cannot be used.',
          'Contact us if you paid for it and we will sort it out.'
        ]));
        break;
      case 'expired':
        card('expired', 'Event has passed', eventLines(ev).concat([
          'This event already happened, so this ticket is no longer usable.'
        ]));
        break;
      case 'being_purchased':
        card('being_purchased', 'Being purchased', eventLines(ev).concat([
          'Someone is buying this ticket right now.',
          'Check back in a minute — it will show as valid once payment is confirmed.'
        ]));
        break;
      case 'not_bought':
      default:
        card('not_bought', 'Not bought yet', eventLines(ev).concat([
          'This ticket code is printed and ready, but nobody has bought it yet.',
          'If it was yours, finish your purchase to activate it.'
        ]), buyBtn);
        break;
    }
  }

  if (!code) {
    card('missing', 'No ticket code', ['Open the link from your ticket QR code or barcode.']);
    return;
  }
  R.api('/api/tickets/verify/' + encodeURIComponent(code)).then(render, function () {
    card('missing', 'Could not check', ['Something went wrong on our side. Please try again in a moment.']);
  });
})();
