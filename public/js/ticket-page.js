/* Ticket check page (/ticket/CODE), what a scanned QR code lands on.
   The ticket's status decides what the visitor sees: not bought yet, held for a
   cash payment, sold, already checked in, void, or the event has passed. A
   progress chain sits on top so the buyer can see exactly where in the ticket's
   life it is right now. */
(function () {
  'use strict';
  var R = window.RNB;
  var box = document.getElementById('ticketCheck');
  if (!R || !box) return;

  var code = (location.pathname.match(/^\/ticket\/([A-Za-z0-9-]+)/) || [])[1] || '';

  // The ticket's life, in order. `status` (the raw database word) says which
  // step the ticket has reached; the bars up to it are filled in.
  var CHAIN = ['Not sold', 'Held', 'Sold', 'Checked in'];
  var STEP = { available: 0, reserved: 1, sold: 2, used: 3 };
  function chain(raw, word) {
    var bad = word === 'void';
    var step = STEP[raw];
    var bars = R.el('div', { class: 'tkv-chain' });
    var labels = R.el('div', { class: 'tkv-chain-labels' });
    CHAIN.forEach(function (label, i) {
      var on = !bad && step != null && i <= step;
      bars.appendChild(R.el('i', { class: on ? 'on' : (bad ? 'bad' : '') }));
      labels.appendChild(R.el('span', { class: on ? 'on' : '', text: label }));
    });
    return R.el('div', { class: 'tkv-track' }, [bars, labels]);
  }

  function card(word, title, lines, cta, raw) {
    var cls = {
      valid: 'tkv-ok', used: 'tkv-dim', void: 'tkv-bad', expired: 'tkv-dim',
      not_bought: 'tkv-warn', being_purchased: 'tkv-warn', missing: 'tkv-bad'
    }[word] || 'tkv-dim';
    var kids = [R.el('p', { class: 'tkv-code', text: code })];
    if (raw) kids.push(chain(raw, word));
    kids.push(R.el('h1', { class: 'display tkv-title ' + cls, text: title }));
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
    if (v.word === 'test') { card('missing', 'Practice ticket', ['Made by the team to test the checkout. It does not let anyone in.'].concat(eventLines(ev))); return; }
    var buyBtn = R.el('a', { class: 'btn btn-primary', href: evHref, text: 'Get tickets' });
    var viewBtn = R.el('a', { class: 'btn btn-ghost', href: evHref, text: 'View event' });
    var askBtn = R.el('a', { class: 'btn btn-ghost', href: R.waLink('', 'Hi! I would like to check my ticket ' + code + ' for ' + (ev.title || 'the event') + '.'), target: '_blank', rel: 'noopener', text: 'Ask on WhatsApp' });
    switch (v.word) {
      case 'valid':
        card('valid', 'Sold: valid ticket', eventLines(ev).concat([
          'This ticket is sold and ready. Show this page or your ticket pass at the door.',
          'One scan per person. It is marked as used the moment you are checked in.'
        ]), viewBtn, v.status);
        break;
      case 'used':
        card('used', 'Active: already checked in', eventLines(ev).concat([
          'This ticket was used at the door and is now spent.',
          'If you believe this is a mistake, speak to a member of staff.'
        ]), null, v.status);
        break;
      case 'void':
        card('void', 'Cancelled: not valid', eventLines(ev).concat([
          'This ticket has been cancelled and cannot be used.',
          'If you paid for it, message us and we will sort it out.'
        ]), askBtn, v.status);
        break;
      case 'expired':
        card('expired', 'Expired: event has passed', eventLines(ev).concat([
          'This event already happened, so this ticket can no longer be used.'
        ]), null, v.status);
        break;
      case 'being_purchased':
        card('being_purchased', 'Held: reserved for a buyer', eventLines(ev).concat([
          'This ticket is held while a cash payment is confirmed.',
          'It turns into a valid ticket as soon as we approve the payment. Check back shortly.'
        ]), askBtn, v.status);
        break;
      case 'not_bought':
      default:
        card('not_bought', 'Not sold yet', eventLines(ev).concat([
          'This code is printed and ready, but nobody has bought it yet.',
          'If it was meant to be yours, finish your purchase to activate it.'
        ]), buyBtn, v.status);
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
